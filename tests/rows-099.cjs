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
   await p.waitForSelector("#asset-body tr");
   await p.evaluate(()=>{
     const base=state.inventory.assets[0];
     state.inventory.assets=Array.from({length:20},(_,i)=>({...base,id:'qa'+i,values:{...base.values,Hostname:'SAMPLE-'+i}}));
     tableSettings.assets.size=20;
     redrawTable("assets",true);
     window.scrollTo(0,0);
   });
   await p.waitForTimeout(300);
   const results=await p.evaluate(()=>{
     const wrap=document.querySelector('.inventory-wrap').getBoundingClientRect();
     const rows=Array.from(document.querySelectorAll('#asset-body tr'),r=>r.getBoundingClientRect());
     return {innerWidth,innerHeight,devicePixelRatio,total:rows.length,
       visible:rows.filter(r=>r.top>=0 && r.bottom<=Math.min(wrap.bottom,innerHeight)).length,
       slot:Math.round(rows[0].height*devicePixelRatio*10)/10,viewport:[Math.round(innerWidth*devicePixelRatio),Math.round(innerHeight*devicePixelRatio)]};
   });
   assert.equal(results.total,20);
   console.log(version,results);
   fs.writeFileSync(path.join(qa,version+".json"),JSON.stringify(results));
   assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
