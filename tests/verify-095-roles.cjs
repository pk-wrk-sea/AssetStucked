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

   const act=name=>p.locator('[data-action="'+name+'"]').first();
   const menu=key=>p.locator('[data-role-open="'+key+'"]');
   const role=(key,name)=>p.locator('[data-role-key="'+key+'"][value="'+name+'"]');
   const shot=name=>p.screenshot({path:path.join(qa,"roles-"+name+".png")});
   p.setDefaultTimeout(5500);
   try{
     await btn("Assets").click();await p.evaluate(()=>captureMode("dark"));
     await p.waitForSelector('#asset-body .role-chip');
     assert.equal(await p.locator('#asset-body .role-chip').first().textContent(),"Site Core");
     await p.locator('#asset-body .role-chip').first().click();
     assert.match(await p.locator('.role-evidence').innerText(),/EIGRP/);
     p.on("dialog",d=>d.accept());
     await p.locator(".role-override select").selectOption("Voice Gateway");
     await p.locator("[data-lock]").click();
     await p.waitForFunction(()=>document.querySelector("#asset-body .role-chip")?.textContent==="Voice Gateway");
     await p.locator("#asset-body .role-chip").first().click();
     assert.match(await p.locator(".role-evidence").innerText(),/Automatic assessment · Site Core/);
     await shot("locked");
     await p.locator("[data-unlock]").click();
     await p.waitForFunction(()=>document.querySelector("#asset-body .role-chip")?.textContent==="Site Core");
     if(!await menu("assets").isVisible())await act("toggle-inventory-options").click();
     await menu("assets").click();
     await role("assets","WLC").check();await role("assets","Site Core").check();
     await shot("picker");
     await p.locator('#role-menu-assets [data-action=role-close]').click();
     assert.equal(await p.locator('#asset-body tr').count(),4);
     await p.locator('#site-filter').selectOption("LAB");
     assert.equal(await p.locator('#asset-body tr').count(),3);
     await p.locator('#asset-search').fill("Device-6");
     assert.equal(await p.locator('#asset-body tr').count(),1);
     await p.locator('#asset-search').fill("");
     await p.evaluate(()=>{window.exports=[];saveDownload=async (blob,name)=>window.exports.push([name,blob.size]);});
     await act("role-export").click();
     await p.waitForFunction(()=>window.exports.length===1);
     await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/device-roles')),btn("Refresh analysis").click()]);
     await p.waitForFunction(()=>!document.querySelector("[data-action=role-export]").disabled);
     await act("select-all-assets").click();
     assert.equal(await p.evaluate(()=>state.selected.size),3);
     await act("go-ping").click();
     await menu("scope").click();await role("scope","WLC").check();
     await p.locator('#role-menu-scope [data-action=role-close]').click();
     assert.ok(await act("submit-scope").isDisabled());
     await act("scope-all").click();await act("submit-scope").click();
     assert.equal(await p.evaluate(()=>scopes.ping.ids.length),2);
     await btn("Config Collector").click();
     await act("role-targets").click();
     await role("scope","Access Switch").check();
     await p.locator('#role-menu-scope [data-action=role-close]').click();
     await act("scope-all").click();await shot("targets");
     await act("submit-scope").click();
     assert.equal(await p.evaluate(()=>scopes.collect.ids.length),3);
     for(const kind of ["ping","collect"]){
       await p.evaluate(k=>{
         go(k);
         const results=state.inventory.assets.slice(0,8).map(a=>({assetIds:[a.id],status:k==="ping"?"Reply received":"Skipped",label:a.values.Hostname,ip:a.values["IP Address"],site:a.values.Site,company:a.values.Company,detail:"Fixture",time:"2026-12-20T00:00:00Z"}));
         state.jobs[k]={id:"lab"+k,kind:k,finished:8,total:8,results,trust:[],done:true};
         renderJob(true);
       },kind);
       await menu(kind).click();await role(kind,"WLC").check();
       await p.locator('#role-menu-'+kind+' [data-action=role-close]').click();
       assert.equal(await p.locator('#job-body tr').count(),2);
       assert.equal(await p.locator('#job-body .role-chip').first().textContent(),"WLC");
       await shot(kind);
     }
     await p.evaluate(()=>{captureMode('light');go('assets')});
     await shot("light");
     await Promise.all([p.waitForRequest(r=>r.url().endsWith("/api/device-roles")&&r.postDataJSON().refresh===true),p.evaluate(()=>{
       const a=state.inventory.assets[0];
       updateJobs({collect:{id:"fixture-finished",kind:"collect",done:true,total:1,finished:1,trust:[],results:[{status:"Collected",snapshotId:"demo",ip:a.values["IP Address"],assetIds:[a.id],time:"2026-12-25T01:00:00Z"}]}});
     })]);
     await p.locator('[data-company="Another"]').click();
     await p.waitForFunction(()=>filteredAssets().length===0);
     await p.locator('[data-company="Example"]').click();
     await p.waitForFunction(()=>filteredAssets().length===3);
     await btn("Config Collector").click();
     assert.equal((await p.locator("#collection-commands").inputValue()).trim().split("\n").length,37);
     await btn("Config Analysis").click();await btn("Site Topology").click();
     await p.waitForFunction(()=>document.querySelector(".site-topology")?.textContent.includes("Site Core"));
     await shot("site");
     await btn("Overview").click();
     await p.locator(".current-role").first().waitFor();
     await btn("Dashboard").click();
     const counts=await p.evaluate(async()=>{
       const row=state.inventory.assets[0];
       row.values.Company="OR";
       refreshCollectionDashboard();
       const before=dashboardRows.length;
       const a=await api("device-roles",{revision:state.inventory.revision});
       await api("device-roles/override",{asset:row.id,role:"Component",revision:a.revision,analyzedAt:a.analyzedAt});
       RoleUI.schedule();
       return before;
     });
     assert.equal(counts,1);
     await p.waitForFunction(()=>dashboardRows.length===0);
     assert.deepEqual(errors,[]);
     console.log("PASS native role filter, evidence, cross-page selection, combined search and site, both reviews, both results, refresh and Excel");
   }catch(e){console.log(errors,await p.locator('#toast').textContent());await shot("failed");throw e;}
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
