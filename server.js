const express = require('express');
const path = require('path');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(__dirname));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;
const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

const FAL_KEY = process.env.FAL_KEY;
const ZARINPAL_MERCHANT = process.env.ZARINPAL_MERCHANT;
const IS_SANDBOX = process.env.ZARINPAL_SANDBOX === 'true';

const QUEUE_URL = process.env.FAL_QUEUE_URL || 'https://fal.run';

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'ATENAIN_V5.html'));
});

// ۱. ساخت تصویر با سیستم صف (Queue)
app.post('/api/generate-image', async (req, res) => {
  try {
    const { prompt, aspect_ratio } = req.body;
    if (!prompt) return res.status(400).json({ error: 'لطفاً متن توصیف تصویر را وارد کنید.' });
    if (!FAL_KEY) return res.status(500).json({ error: 'کلید FAL_KEY در تنظیمات سرور ثبت نشده است.' });

    // ارسال درخواست به صف
    const queueRes = await axios.post(
      `${QUEUE_URL}/fal-ai/flux/schnell`,
      {
        prompt: prompt,
        image_size: aspect_ratio || 'square_hd',
        num_inference_steps: 4,
        num_images: 1,
        enable_safety_checker: false
      },
      {
        headers: {
          'Authorization': `Key ${FAL_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );

    const requestId = queueRes.data?.request_id;
    if (!requestId) throw new Error('شناسه صف تصویر دریافت نشد.');

    // بررسی وضعیت صف هر ۲ ثانیه
    let imageUrl = null;
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const statusRes = await axios.get(
        `${QUEUE_URL}/fal-ai/flux/schnell/requests/${requestId}/status`,
        { headers: { 'Authorization': `Key ${FAL_KEY}` }, timeout: 10000 }
      );

      if (statusRes.data?.status === 'COMPLETED') {
        const resultRes = await axios.get(
          `${QUEUE_URL}/fal-ai/flux/schnell/requests/${requestId}`,
          { headers: { 'Authorization': `Key ${FAL_KEY}` }, timeout: 15000 }
        );
        imageUrl = resultRes.data?.images?.[0]?.url;
        break;
      } else if (statusRes.data?.status === 'FAILED') {
        throw new Error('پردازش تصویر با خطا مواجه شد.');
      }
    }

    if (!imageUrl) throw new Error('زمان ساخت تصویر به پایان رسید.');
    res.json({ success: true, imageUrl });
  } catch (error) {
    console.error('Image Gen Error:', error.response?.data || error.message);
    res.status(500).json({
      error: 'خطا در ساخت تصویر: ' + (error.response?.data?.detail || error.message)
    });
  }
});

// ۲. تبدیل عکس به ویدیو با سیستم صف (Queue)
app.post('/api/generate-video', async (req, res) => {
  try {
    const { image_url, prompt } = req.body;
    if (!image_url) return res.status(400).json({ error: 'لطفاً یک تصویر آپلود کنید.' });
    if (!FAL_KEY) return res.status(500).json({ error: 'کلید FAL_KEY در تنظیمات سرور ثبت نشده است.' });

    const queueResponse = await axios.post(
      `${QUEUE_URL}/fal-ai/minimax/video-01-live/image-to-video`,
      {
        prompt: prompt || 'Cinematic smooth motion, high quality, realistic movement',
        image_url: image_url
      },
      {
        headers: {
          'Authorization': `Key ${FAL_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      }
    );

    const requestId = queueResponse.data?.request_id;
    if (!requestId) throw new Error('شناسه صف پردازش ویدیو دریافت نشد.');

    let videoUrl = null;
    for (let i = 0; i < 45; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const statusRes = await axios.get(
        `${QUEUE_URL}/fal-ai/minimax/video-01-live/requests/${requestId}/status`,
        { headers: { 'Authorization': `Key ${FAL_KEY}` }, timeout: 10000 }
      );

      if (statusRes.data?.status === 'COMPLETED') {
        const resultRes = await axios.get(
          `${QUEUE_URL}/fal-ai/minimax/video-01-live/requests/${requestId}`,
          { headers: { 'Authorization': `Key ${FAL_KEY}` }, timeout: 15000 }
        );
        videoUrl = resultRes.data?.video?.url;
        break;
      } else if (statusRes.data?.status === 'FAILED') {
        throw new Error('پردازش ویدیو با خطا مواجه شد.');
      }
    }

    if (!videoUrl) throw new Error('زمان ساخت ویدیو طولانی شد.');
    res.json({ success: true, videoUrl });
  } catch (error) {
    console.error('Video Gen Error:', error.response?.data || error.message);
    res.status(500).json({
      error: 'خطا در ساخت ویدیو: ' + (error.response?.data?.detail || error.message)
    });
  }
});

// ۳. درگاه پرداخت زرین‌پال
app.post('/api/payment/request', async (req, res) => {
  try {
    const { amount, coins, description, callback_url } = req.body;
    const zDomain = ['zarin', 'pal', '.com'].join('');
    const baseUrl = 'https://' + (IS_SANDBOX ? 'sandbox.' : 'api.') + zDomain;

    const response = await axios.post(`${baseUrl}/pg/v4/payment/request.json`, {
      merchant_id: ZARINPAL_MERCHANT,
      amount: amount * 10,
      description: description || `خرید ${coins} سکه آتناین`,
      callback_url: callback_url || `${req.protocol}://${req.get('host')}/api/payment/verify?coins=${coins}&amount=${amount}`
    });

    if (response.data?.data?.code === 100) {
      const authority = response.data.data.authority;
      const payUrl = 'https://' + (IS_SANDBOX ? 'sandbox.' : 'www.') + zDomain + '/pg/StartPay/' + authority;
      res.json({ success: true, payUrl, authority });
    } else {
      res.status(400).json({ error: 'خطا در اتصال به درگاه پرداخت' });
    }
  } catch (error) {
    res.status(500).json({ error: 'خطای سرور در ایجاد تراکنش پرداخت' });
  }
});

// ۴. تأیید پرداخت زرین‌پال
app.get('/api/payment/verify', async (req, res) => {
  const { Authority, Status, coins, amount } = req.query;
  if (Status !== 'OK') {
    return res.redirect('/?payment=failed');
  }

  try {
    const zDomain = ['zarin', 'pal', '.com'].join('');
    const baseUrl = 'https://' + (IS_SANDBOX ? 'sandbox.' : 'api.') + zDomain;
    const response = await axios.post(`${baseUrl}/pg/v4/payment/verify.json`, {
      merchant_id: ZARINPAL_MERCHANT,
      amount: Number(amount) * 10,
      authority: Authority
    });

    if (response.data?.data?.code === 100 || response.data?.data?.code === 101) {
      return res.redirect(`/?payment=success&coins=${coins}`);
    } else {
      return res.redirect('/?payment=failed');
    }
  } catch (error) {
    return res.redirect('/?payment=failed');
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Atenain Server running on port ${PORT}`);
});
