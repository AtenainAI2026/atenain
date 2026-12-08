const express = require('express');
const path = require('path');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.static(__dirname));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;
const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

const FAL_KEY = process.env.FAL_KEY;
const ZARINPAL_MERCHANT = process.env.ZARINPAL_MERCHANT || '00000000-0000-0000-0000-000000000000';
const IS_SANDBOX = process.env.ZARINPAL_SANDBOX !== 'false';

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'ATENAIN_V5.html'));
});

// ساخت تصویر با هوش مصنوعی (کسر ۲ سکه)
app.post('/api/generate-image', async (req, res) => {
  try {
    const { prompt, style, aspectRatio } = req.body;
    if (!FAL_KEY) {
      return res.status(400).json({ error: 'کلید هوش مصنوعی (FAL_KEY) هنوز در لیارا ثبت نشده است.' });
    }

    const fullPrompt = `${prompt}, ${style || 'realistic'} style, high quality, masterpiece`;
    const response = await axios.post(
      'https://fal.run',
      {
        prompt: fullPrompt,
        image_size: aspectRatio === '16:9' ? 'landscape_16_9' : aspectRatio === '9:16' ? 'portrait_16_9' : 'square_hd',
        num_images: 1,
        enable_safety_checker: true
      },
      {
        headers: {
          'Authorization': `Key ${FAL_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const imageUrl = response.data?.images?.[0]?.url;
    if (!imageUrl) throw new Error('تصویری از سرور دریافت نشد.');
    res.json({ success: true, imageUrl });
  } catch (err) {
    console.error('Image Error:', err.response?.data || err.message);
    res.status(500).json({ error: 'خطا در ساخت تصویر. لطفاً اعتبار حساب Fal.ai را بررسی کنید.' });
  }
});

// تبدیل عکس به ویدیو (کسر ۱۵ سکه)
app.post('/api/generate-video', async (req, res) => {
  try {
    const { imageBase64, prompt } = req.body;
    if (!FAL_KEY) {
      return res.status(400).json({ error: 'کلید هوش مصنوعی (FAL_KEY) هنوز در لیارا ثبت نشده است.' });
    }
    if (!imageBase64) {
      return res.status(400).json({ error: 'لطفاً ابتدا یک عکس انتخاب کنید.' });
    }

    const response = await axios.post(
      'https://fal.run',
      {
        prompt: prompt || 'cinematic smooth motion, high quality',
        image_url: imageBase64,
        duration: '5'
      },
      {
        headers: {
          'Authorization': `Key ${FAL_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 120000
      }
    );

    const videoUrl = response.data?.video?.url;
    if (!videoUrl) throw new Error('ویدیویی از سرور دریافت نشد.');
    res.json({ success: true, videoUrl });
  } catch (err) {
    console.error('Video Error:', err.response?.data || err.message);
    res.status(500).json({ error: 'خطا در ساخت ویدیو. این عملیات ممکن است تا ۱ دقیقه زمان ببرد.' });
  }
});

// درگاه پرداخت زرین‌پال
app.post('/api/pay', async (req, res) => {
  try {
    const baseUrl = IS_SANDBOX ? 'https://zarinpal.com' : 'https://zarinpal.com';
    const callbackUrl = `${req.protocol}://${req.get('host')}/api/verify`;

    const response = await axios.post(`${baseUrl}/pg/v4/payment/request.json`, {
      merchant_id: ZARINPAL_MERCHANT,
      amount: 500000, // ۵۰ هزار تومان معادل ۵۰۰ هزار ریال
      callback_url: callbackUrl,
      description: 'خرید بسته ۵۰ سکه آتناین'
    });

    const authority = response.data?.data?.authority;
    if (authority) {
      const startPayUrl = IS_SANDBOX
        ? `https://zarinpal.com{authority}`
        : `https://zarinpal.com{authority}`;
      res.json({ url: startPayUrl });
    } else {
      res.status(400).json({ error: 'خطا در اتصال به درگاه زرین‌پال' });
    }
  } catch (err) {
    res.status(500).json({ error: 'خطای سرور در پرداخت' });
  }
});

app.get('/api/verify', async (req, res) => {
  const { Authority, Status } = req.query;
  if (Status !== 'OK') {
    return res.redirect('/?payment=failed');
  }
  try {
    const baseUrl = IS_SANDBOX ? 'https://zarinpal.com' : 'https://zarinpal.com';
    const response = await axios.post(`${baseUrl}/pg/v4/payment/verify.json`, {
      merchant_id: ZARINPAL_MERCHANT,
      amount: 500000,
      authority: Authority
    });

    if (response.data?.data?.code === 100 || response.data?.data?.code === 101) {
      return res.redirect('/?payment=success');
    }
    res.redirect('/?payment=failed');
  } catch (err) {
    res.redirect('/?payment=failed');
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Atenain server running on port ${PORT}`));
