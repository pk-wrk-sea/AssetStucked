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
   await btn("Assets").click();
   await p.waitForSelector('#asset-body tr');
   await action('columns-config').click();
   const chosen=()=>p.locator("#selected-columns option").allTextContents();
   const labels=await chosen();
   assert.equal(labels.length,27);
   assert.deepEqual(labels.slice(-2),["Software_Image","MA_Vendor"]);
   assert.equal(await p.locator("#available-columns option").count(),0);
   await p.locator("#selected-columns").selectOption("MA_Vendor");
   await action('columns-remove').click();
   await action('columns-apply').click();
   await p.reload();await btn('Assets').click();
   await action('columns-config').click();
   assert.equal((await chosen()).length,26);
   assert.deepEqual(await p.locator('#available-columns option').allTextContents(),['MA_Vendor']);
   await action('columns-reset').click();await action('columns-apply').click();
   await action("add-row").click();
   await p.locator('input[data-new-field="Hostname"]').fill("LAB-VENDOR");
   await p.locator(".asset-extra-fields summary").click();
   await p.locator('input[data-new-field="MA_Vendor"]').fill("001 QA");
   await action('save-row').click();
   await p.waitForFunction(()=>state.inventory.assets.some(x=>x.values.MA_Vendor==="001 QA"));
   assert.equal(await p.locator("#asset-head").getByText("MA_Vendor",{exact:true}).count(),1);
   assert.ok(await p.evaluate(()=>{
     const original=state.inventory.columns.filter(k=>k!=="MA_Vendor").reverse();
     savePreference("table-columns", [...original,"Location","junk-id"]);
     savePreference("vendor-layout-092",false);
     updateInventory(state.inventory);
     const expected=original.slice();expected.splice(1,0,"MA_Vendor");
     return JSON.stringify(visibleColumns())===JSON.stringify(expected);
   }));
   assert.deepEqual(errors,[]);
   console.log("PASS 27 default headers, saved hidden layout, reset, vendor add, custom order upgrade");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
