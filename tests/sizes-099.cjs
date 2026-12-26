const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");
const {chromium}=require("playwright");
(async()=>{
 const port=process.env.NODELEDGER_CDP_QA;
 let browser;
 for(let i=0;i<55&&!browser;i++){
   try{browser=await chromium.connectOverCDP("http://127.0.0.1:"+port,{timeout:850});}catch{await new Promise(r=>setTimeout(r,240));}
 }
 assert.ok(browser,"WebView not ready");
 try{
   const ctx=browser.contexts()[0],p=ctx.pages()[0]||await ctx.waitForEvent("page");
   const errors=[];p.on("pageerror",e=>errors.push(e.message));
   p.setDefaultTimeout(20000);
   await p.waitForURL("http://127.0.0.1:*/**");
   const btn=name=>p.getByRole("button",{name,exact:true});
   const version=await p.locator("#app-version").textContent();
   const qa=process.env.NODELEDGER_QA_OUTPUT;
   await p.waitForSelector('#asset-body tr');
   const cdp=await ctx.newCDPSession(p);
   for(const [width,height] of [[1920,1080],[1366,720],[1093,570],[842,540],[690,430],[500,390],[324,260]]){
     await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
     await p.waitForTimeout(110);
     const r=await p.evaluate(()=>{
       const outside=el=>el.getBoundingClientRect().right>innerWidth+1||el.getBoundingClientRect().left < -1;
       const controls=[...document.querySelectorAll('.app-zoom button, #mode')];
       const results={width:innerWidth,scroll:document.documentElement.scrollWidth,miss:controls.filter(outside).length,top:Math.round(document.querySelector('#asset-body').getBoundingClientRect().top)};
       return results;
     });
     console.log(width,r);
     assert.ok(!r.miss && r.scroll <= r.width+2,JSON.stringify(r));
   }
   await cdp.send('Emulation.clearDeviceMetricsOverride');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
