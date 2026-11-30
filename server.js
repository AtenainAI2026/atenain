import express from 'express';
import crypto from 'node:crypto';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
const apiKey = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';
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
app.get('/api/health',(req,res)=>res.json({ok:true,engineConfigured:Boolean(apiKey),model}));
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
