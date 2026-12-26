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

   assert.equal(version,"v0.9.5");
   const action=name=>p.locator('[data-action="'+name+'"]').first();
   const shot=name=>p.screenshot({path:path.join(qa,name+'.png')});
   try {
     await btn("Assets").click();
     await p.waitForSelector('#asset-body tr');
     assert.equal(await p.evaluate(()=>state.inventory.assets.length),68);
     await action('select-all-assets').click();
     await action('duplicates').click();
     await p.waitForSelector('#dupe-strategy');
     assert.ok(await action('dupe-review').isDisabled());
     await action('dupe-all').click();
     const kept=()=>p.locator('.dm-kept strong').first().textContent();
     assert.equal(await kept(),'Old-0');
     await shot('duplicates-best');
     await p.locator('#dupe-strategy').selectOption('latest');
     assert.equal(await kept(),'New-0');
     await action('dupe-next').click();
     assert.equal(await kept(),'New-15');
     await p.locator('.dm-line input[type=radio]').first().check();
     assert.equal(await kept(),'Old-15');
     await p.locator('#dupe-search').fill('SN-33');
     assert.equal(await kept(),'New-33');
     await action('dupe-clear').click();
     assert.ok(await action('dupe-review').isDisabled());
     await action('dupe-all').click();
     await action('dupe-review').click();
     await p.waitForSelector('[data-action="dupe-apply"]');
     assert.match(await action('dupe-apply').textContent(),/34/);
     await p.locator('.dm-fields summary').first().click();
     assert.match(await p.locator('.dm-compare').first().textContent(),/HQ/);
     await shot('duplicates-review');
     await action('dupe-back').click();
     await p.locator('#dupe-strategy').selectOption('best');
     await action('dupe-review').click();
     await action('dupe-apply').click();
     await p.waitForFunction(()=>state.inventory.deleted.length===34 && !state.selected.size);
     await p.reload();await btn('Assets').click();
     await p.waitForSelector('#asset-body tr');
     assert.equal(await p.evaluate(()=>state.inventory.assets.filter(a=>a.values.MA_Vendor==="001 Vendor" && a.values.Room==="FIRST").length),34);
     await btn('Data Changed').click();
     await p.locator("#history-kind").selectOption("Duplicate Removed");
     await p.waitForFunction(()=>document.body.innerText.includes("34 changes"));
     await btn("Deleted assets").click();
     await p.waitForSelector("#deleted-body tr");
     assert.deepEqual(errors,[]);
     console.log("PASS desktop duplicate manager, auto-select all pages, both strategies, manual override, compare, filter, review, back, commit, reload, audit and archive");
   }catch(e){console.log(errors,await p.locator("#dialog .modal-error").textContent({timeout:500}).catch(()=>""));await shot('duplicates-failed');throw e;}
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
