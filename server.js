import express from 'express';
import crypto from 'node:crypto';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// تنظیمات کلید هوش مصنوعی Fal.ai
const falKey = process.env.FAL_KEY;
const falModel = process.env.FAL_MODEL || 'fal-ai/flux/schnell';

// تنظیمات درگاه پرداخت زرین‌پال
const ZARINPAL_MERCHANT_ID = process.env.ZARINPAL_MERCHANT_ID || '00000000-0000-0000-0000-000000000000';
const IS_SANDBOX = process.env.ZARINPAL_SANDBOX !== 'false';
const ZARINPAL_BASE_URL = IS_SANDBOX ? 'https://zarinpal.com' : 'https://zarinpal.com';
const ZARINPAL_STARTPAY_URL = IS_SANDBOX ? 'https://zarinpal.com' : 'https://zarinpal.com';
const PACKAGE_AMOUNT_IRR = 500000; // معادل ۵۰,۰۰۰ تومان

const ratioMap = {
  '1:1': 'square_hd',
  '16:9': 'landscape_16_9',
  '9:16': 'portrait_16_9',
  '4:5': 'portrait_4_3',
  '3:2': 'landscape_4_3',
  '21:9': 'landscape_16_9'
};

const allowedStyles = new Set(['واقع‌گرایانه','سینمایی','فانتزی','انیمه','هنری','سه‌بعدی']);
const buckets = new Map();

function rateLimit(req, res, next) {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const slot = buckets.get(key) || { start: now, count: 0 };
  if (now - slot.start > 60_000) { slot.start = now; slot.count = 0; }
  slot.count++;
  buckets.set(key, slot);
  if (slot.count > 5) {
    return res.status(429).json({ error: 'تعداد درخواست‌های شما در این دقیقه زیاد است. کمی بعد دوباره تلاش کنید.' });
  }
  next();
}

app.get('/api/health', (req, res) => res.json({
  ok: true,
  engine: 'fal.ai',
  engineConfigured: Boolean(falKey),
  model: falModel,
  sandbox: IS_SANDBOX
}));

// ۱. ایجاد درخواست پرداخت زرین‌پال
app.post('/api/payment/request', async (req, res) => {
  try {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol;
    const host = req.get('host');
    const callbackUrl = `${protocol}://${host}/api/payment/verify`;

    const response = await fetch(`${ZARINPAL_BASE_URL}/v4/payment/request.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        merchant_id: ZARINPAL_MERCHANT_ID,
        amount: PACKAGE_AMOUNT_IRR,
        callback_url: callbackUrl,
        description: 'خرید بسته ۵۰ سکه آتناین'
      })
    });

    const result = await response.json();
    if (result?.data?.code === 100 && result?.data?.authority) {
      return res.json({
        ok: true,
        paymentUrl: `${ZARINPAL_STARTPAY_URL}${result.data.authority}`
      });
    }
    return res.status(400).json({ error: 'خطا در ایجاد تراکنش زرین‌پال', details: result?.errors });
  } catch (err) {
    return res.status(500).json({ error: 'خطای ارتباط با سرور درگاه پرداخت.' });
  }
});

// ۲. تایید نهایی پرداخت پس از بازگشت از بانک
app.get('/api/payment/verify', async (req, res) => {
  const { Authority, Status } = req.query;
  if (Status !== 'OK' || !Authority) {
    return res.redirect('/?payment=failed');
  }

  try {
    const response = await fetch(`${ZARINPAL_BASE_URL}/v4/payment/verify.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        merchant_id: ZARINPAL_MERCHANT_ID,
        amount: PACKAGE_AMOUNT_IRR,
        authority: Authority
      })
    });

    const result = await response.json();
    if (result?.data?.code === 100 || result?.data?.code === 101) {
      const refId = result.data.ref_id;
      return res.redirect(`/?payment=success&ref=${refId}&coins=50`);
    }
    return res.redirect('/?payment=failed');
  } catch (err) {
    return res.redirect('/?payment=error');
  }
});

// ۳. ساخت تصویر حرفه‌ای با سرویس Fal.ai
app.post('/api/generate', rateLimit, async (req, res) => {
  if (!falKey) {
    return res.status(503).json({
      error: 'کلید هوش مصنوعی Fal.ai تنظیم نشده است. مدیر سایت باید متغیر FAL_KEY را در لیارا ثبت کند.'
    });
  }

  const { prompt, style = 'واقع‌گرایانه', ratio = '1:1' } = req.body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'لطفاً متن توضیح تصویر را وارد کنید.' });
  }
  if (prompt.length > 4000) {
    return res.status(400).json({ error: 'متن پرامپت بیش از حد طولانی است.' });
  }
  if (!allowedStyles.has(style)) {
    return res.status(400).json({ error: 'سبک تصویر انتخاب‌شده معتبر نیست.' });
  }

  const imageSize = ratioMap[ratio] || 'square_hd';
  const styleEnglishMap = {
    'واقع‌گرایانه': 'photorealistic, ultra detailed, 8k resolution, natural lighting',
    'سینمایی': 'cinematic shot, dramatic lighting, movie still, high detail, 8k',
    'فانتزی': 'fantasy art, magical atmosphere, epic composition, vibrant colors',
    'انیمه': 'anime style, studio ghibli and modern anime aesthetic, sharp lines',
    'هنری': 'digital art, artistic masterpiece, painterly texture, creative',
    'سه‌بعدی': '3d render, unreal engine 5, octane render, volumetric lighting'
  };

  const enhancedPrompt = `${prompt.trim()}, ${styleEnglishMap[style] || ''}`;

  try {
    const response = await fetch(`https://fal.run{falModel}`, {
      method: 'POST',
      headers: {
        'Authorization': `Key ${falKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        prompt: enhancedPrompt,
        image_size: imageSize,
        num_images: 1,
        enable_safety_checker: true
      })
    });

    const payload = await response.json();
    if (!response.ok) {
      const msg = payload?.detail || payload?.error || `خطای سرویس هوش مصنوعی (${response.status})`;
      return res.status(502).json({ error: msg });
    }

    const imageUrl = payload?.images?.[0]?.url;
    if (!imageUrl) {
      return res.status(502).json({ error: 'تصویری از سرور هوش مصنوعی دریافت نشد.' });
    }

    res.json({
      images: [imageUrl],
      model: falModel,
      requestId: crypto.randomUUID()
    });
  } catch (err) {
    res.status(500).json({ error: 'خطا در ارتباط با سرور هوش مصنوعی. لطفاً دوباره تلاش کنید.' });
  }
});

app.use(express.static('.', { index: 'ATENAIN_V5.html' }));
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`ATENAIN backend listening on ${port}`));
