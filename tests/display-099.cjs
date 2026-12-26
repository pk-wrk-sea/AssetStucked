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
   const delay=()=>p.waitForTimeout(220);
   const zoom=async n=>{await p.waitForFunction(v=>document.querySelector('#zoom-reset')?.textContent===v+'%',n,{timeout:3000});await delay()};
   const stats=()=>p.evaluate(()=>({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,
       row:document.querySelector('#asset-body tr:not(.virtual-spacer)')?.getBoundingClientRect().height,
       level:document.querySelector('#zoom-reset').textContent,mode:document.documentElement.dataset.density}));
   if(process.argv.includes("--restore")){
     await zoom(110);
     assert.equal((await stats()).mode,"standard");
     console.log("PASS 110% Standard restored in new process");
     return;
   }
   await zoom(90);
   const before=await stats();
   console.log('Default',before);
   assert.equal(before.mode,"compact");
   await p.screenshot({path:path.join(qa,"compact.png")});
   await p.locator('#zoom-in').click();await zoom(100);
   console.log('100%',await stats());
   assert.ok((await stats()).w < before.w);
   await p.keyboard.press('Control+Minus');await zoom(90);
   await p.keyboard.press('Control+Equal');await zoom(100);
   await p.keyboard.press('Control+NumpadAdd');await zoom(110);
   await p.keyboard.press('Control+0');await zoom(100);
   await p.mouse.move(325,250);
   await p.keyboard.down('Control');await p.mouse.wheel(0,-105);await p.keyboard.up('Control');await zoom(110);
   await p.locator("#zoom-reset").click();await zoom(100);
   for(let i=0;i<6;i++)await p.keyboard.press('Control+Equal');
   await zoom(150);assert.ok(await p.locator('#zoom-in').isDisabled());
   await p.screenshot({path:path.join(qa,'large.png')});
   for(let i=0;i<9;i++)await p.keyboard.press('Control+Minus');
   await zoom(80);assert.ok(await p.locator('#zoom-out').isDisabled());
   await btn("Settings").click();
   await p.locator('#display-density').selectOption("standard");
   await p.locator('#display-zoom').selectOption("100");await zoom(100);
   await btn('Assets').click();await delay();
   const standard=await stats();console.log('Standard',standard);
   assert.ok(standard.row>before.row);
   await btn('Settings').click();
   await p.locator('#display-defaults').click();await zoom(90);
   await p.screenshot({path:path.join(qa,'settings.png')});
   await btn('Assets').click();
   await p.evaluate(()=>{
     const base=state.inventory.assets[0];
     state.inventory.assets=Array.from({length:1000},(_,i)=>({...base,id:'qa'+i,values:{...base.values,Hostname:'TEST-'+i}}));
     tableSettings.assets.size=0;
     redrawTable("assets",true);
   });
   await delay();
   const wrap=p.locator('.inventory-wrap');
   await wrap.evaluate(w=>w.scrollTop=w.scrollHeight);await delay();
   const last=await wrap.evaluate(w=>[w.scrollTop,w.scrollHeight,w.querySelectorAll('input[data-select]').length,w.querySelectorAll('.virtual-spacer').length]);
   console.log('1000 rows',last,await stats());
   assert.ok(last[0]>35000&&last[2]<100&&last[3]===2);
   await wrap.evaluate(w=>w.scrollTop=15000);await delay();
   await p.keyboard.press('Control+Minus');await zoom(80);
   assert.ok(Math.abs(await wrap.evaluate(w=>w.scrollTop)-15000)<100);
   console.log('PASS zoom controls, shortcuts, density, 1000-row table position');
   await btn('Settings').click();await p.locator('#display-density').selectOption('standard');
   await p.locator('#display-zoom').selectOption('110');await zoom(110);
   await p.waitForFunction(()=>document.documentElement.dataset.density==="standard");
   assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
