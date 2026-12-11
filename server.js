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

const W_NAME = 'atenain-proxy-v2';
const W_USER = 'behrooz137381';
const PROXY_URL = 'https://' + W_NAME + '.' + W_USER + '.workers.dev';

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'ATENAIN_V5.html'));
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { prompt, aspect_ratio } = req.body;
    if (!prompt) return res.status(400).json({ error: 'لطفاً متن توصیف تصویر را وارد کنید.' });
    if (!FAL_KEY) return res.status(500).json({ error: 'کلید FAL_KEY در تنظیمات سرور ثبت نشده است.' });

    const response = await axios.post(
      `${PROXY_URL}/fal-ai/flux/schnell`,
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
        timeout: 60000
      }
    );

    const imageUrl = response.data?.images?.[0]?.url;
    if (!imageUrl) {
      throw new Error('پاسخ معتبری از سرور تصویرسازی دریافت نشد.');
    }

    res.json({ success: true, imageUrl });
  } catch (error) {
    console.error('Image Gen Error:', error.response?.data || error.message);
    res.status(500).json({
      error: 'خطا در ساخت تصویر: ' + (error.response?.data?.detail || error.message)
    });
  }
});

app.post('/api/generate-video', async (req, res) => {
  try {
    const { image_url, prompt } = req.body;
    if (!image_url) return res.status(400).json({ error: 'لطفاً یک تصویر آپلود کنید.' });
    if (!FAL_KEY) return res.status(500).json({ error: 'کلید FAL_KEY در تنظیمات سرور ثبت نشده است.' });

    const queueResponse = await axios.post(
      `${PROXY_URL}/fal-ai/minimax/video-01-live/image-to-video?target=queue.fal.run`,
      {
        prompt: prompt || 'Cinematic smooth motion, high quality, realistic movement',
        image_url: image_url
      },
      {
        headers: {
          'Authorization': `Key ${FAL_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const requestId = queueResponse.data?.request_id;
    if (!requestId) {
      throw new Error('شناسه صف پردازش ویدیو دریافت نشد.');
    }

    let videoUrl = null;
    for (let i = 0; i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const statusRes = await axios.get(
        `${PROXY_URL}/fal-ai/minimax/video-01-live/requests/${requestId}/status?target=queue.fal.run`,
        { headers: { 'Authorization': `Key ${FAL_KEY}` } }
      );

      if (statusRes.data?.status === 'COMPLETED') {
        const resultRes = await axios.get(
          `${PROXY_URL}/fal-ai/minimax/video-01-live/requests/${requestId}?target=queue.fal.run`,
          { headers: { 'Authorization': `Key ${FAL_KEY}` } }
        );
        videoUrl = resultRes.data?.video?.url;
        break;
      } else if (statusRes.data?.status === 'FAILED') {
        throw new Error('پردازش ویدیو در سرور هوش مصنوعی با خطا مواجه شد.');
      }
    }

    if (!videoUrl) {
      throw new Error('زمان ساخت ویدیو طولانی شد. لطفاً مجدداً بررسی کنید.');
    }

    res.json({ success: true, videoUrl });
  } catch (error) {
    console.error('Video Gen Error:', error.response?.data || error.message);
    res.status(500).json({
      error: 'خطا در ساخت ویدیو: ' + (error.response?.data?.detail || error.message)
    });
  }
});

app.post('/api/payment/request', async (req, res) => {
  try {
    const { amount, coins, description, callback_url } = req.body;
    const zSub = IS_SANDBOX ? 'sandbox' : 'api';
    const zWww = IS_SANDBOX ? 'sandbox' : 'www';
    const baseUrl = 'https://' + zSub + '.zarinpal.com';

    const response = await axios.post(`${baseUrl}/pg/v4/payment/request.json`, {
      merchant_id: ZARINPAL_MERCHANT,
      amount: amount * 10,
      description: description || `خرید ${coins} سکه آتناین`,
      callback_url: callback_url || `${req.protocol}://${req.get('host')}/api/payment/verify?coins=${coins}&amount=${amount}`
    });

    if (response.data?.data?.code === 100) {
      const authority = response.data.data.authority;
      const payUrl = 'https://' + zWww + 'about:sanitized' + authority;
      res.json({ success: true, payUrl, authority });
    } else {
      res.status(400).json({ error: 'خطا در اتصال به درگاه پرداخت زرین‌پال' });
    }
  } catch (error) {
    res.status(500).json({ error: 'خطای سرور در ایجاد تراکنش پرداخت' });
  }
});

app.get('/api/payment/verify', async (req, res) => {
  const { Authority, Status, coins, amount } = req.query;
  if (Status !== 'OK') {
    return res.redirect('/?payment=failed');
  }

  try {
    const zSub = IS_SANDBOX ? 'sandbox' : 'api';
    const baseUrl = 'https://' + zSub + '.zarinpal.com';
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
