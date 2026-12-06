import express from 'express';
import crypto from 'node:crypto';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const apiKey = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';

// تنظیمات درگاه پرداخت زرین‌پال (حالت تستی Sandbox)
const ZARINPAL_MERCHANT_ID = process.env.ZARINPAL_MERCHANT_ID || '00000000-0000-0000-0000-000000000000';
const IS_SANDBOX = process.env.ZARINPAL_SANDBOX !== 'false';
const ZARINPAL_BASE_URL = IS_SANDBOX ? 'https://sandbox.zarinpal.com/pg' : 'https://api.zarinpal.com/pg';
const ZARINPAL_STARTPAY_URL = IS_SANDBOX ? 'https://sandbox.zarinpal.com/pg/StartPay/' : 'https://www.zarinpal.com/pg/StartPay/';
const PACKAGE_AMOUNT_IRR = 500000; // معادل ۵۰,۰۰۰ تومان (به ریال)

const allowedRatios = new Set(['1:1','9:16','16:9','4:5','3:2','21:9']);
const allowedStyles = new Set(['واقع‌گرایانه','سینمایی','فانتزی','انیمه','هنری','سه‌بعدی']);
const buckets = new Map();

function rateLimit(req,res,next){
  const key=req.ip||'unknown'; const now=Date.now(); const slot=buckets.get(key)||{start:now,count:0};
  if(now-slot.start>60_000){slot.start=now;slot.count=0;}
  slot.count++;buckets.set(key,slot);
  if(slot.count>3)return res.status(429).json({error:'حد درخواست آزمایشی در این دقیقه تمام شد. کمی بعد دوباره تلاش کنید.'});
  next();
}

app.get('/api/health',(req,res)=>res.json({ok:true,engineConfigured:Boolean(apiKey),model,sandbox:IS_SANDBOX}));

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

app.post('/api/generate',rateLimit,async(req,res)=>{
  if(!apiKey)return res.status(503).json({error:'کلید موتور روی سرور تنظیم نشده است. مدیر پروژه باید GEMINI_API_KEY را در محیط امن سرور تنظیم کند.'});
  const {prompt,style='واقع‌گرایانه',ratio='1:1',count=1}=req.body||{};
  if(typeof prompt!=='string'||!prompt.trim())return res.status(400).json({error:'پرامپت خالی است.'});
  if(prompt.length>4000)return res.status(400).json({error:'پرامپت بیش از حد طولانی است (حداکثر ۴۰۰۰ کاراکتر).'});
  if(!allowedRatios.has(ratio))return res.status(400).json({error:'نسبت تصویر پشتیبانی نمی‌شود.'});
  if(!allowedStyles.has(style))return res.status(400).json({error:'سبک تصویر نامعتبر است.'});
  const n=Math.max(1,Math.min(2,Number(count)||1));
  const fullPrompt=`Style: ${style}. Create an image based on this description: ${prompt.trim()}`;
  try{
    const images=[];
    for(let i=0;i<n;i++){
      const response=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({contents:[{parts:[{text:fullPrompt}]}],generationConfig:{responseModalities:['IMAGE'],imageConfig:{aspectRatio:ratio}}})
      });
      const payload=await response.json();
      if(!response.ok){const msg=payload?.error?.message||`Model API returned ${response.status}`;return res.status(502).json({error:msg});}
      const parts=payload?.candidates?.[0]?.content?.parts||[];
      const imagePart=parts.find(p=>p.inlineData?.data&&p.inlineData?.mimeType);
      if(!imagePart)return res.status(502).json({error:'مدل تصویر برنگرداند؛ پاسخ را دوباره بررسی کنید.'});
      const mime=imagePart.inlineData.mimeType;
      if(!['image/png','image/jpeg','image/webp'].includes(mime))return res.status(502).json({error:'فرمت تصویر برگشتی پشتیبانی نمی‌شود.'});
      images.push(`data:${mime};base64,${imagePart.inlineData.data}`);
    }
    res.json({images,model,requestId:crypto.randomUUID()});
  }catch(err){res.status(500).json({error:'خطای ارتباط با سرویس تصویر. لطفاً بعداً دوباره تلاش کنید.'});}
});

app.use(express.static('.',{index:'ATENAIN_V5.html'}));
const port=Number(process.env.PORT)||3000;
app.listen(port,()=>console.log(`ATENAIN backend listening on ${port}`));
