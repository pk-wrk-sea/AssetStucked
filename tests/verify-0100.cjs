const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");
const {chromium}=require("playwright");
(async()=>{
 const port=process.env.NODELEDGER_CDP_QA;
 let browser;
 for(let i=0;i<135&&!browser;i++){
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
   if (process.argv.includes("--workspace")) {
     await p.waitForSelector("#asset-body");
     const jobs=[];
     p.on("request",r=>{if(/\/api\/(ping|collect|collect-retry)$/.test(r.url()))jobs.push(r.url())});
     const shot=async label=>{
       const c=await ctx.newCDPSession(p);
       const data=await c.send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
       fs.writeFileSync(path.join(qa,"trial-"+label+".png"),Buffer.from(data.data,"base64"));
       await c.detach();
     };
     const preview=async()=>p.waitForSelector(".target-stats");
     await btn("Settings").click();
     for(const [name,zoom] of [["Large",110],["Comfortable",100],["Compact",90]]){
       await btn(name+" · "+zoom+"%").click();
       await p.waitForFunction(z=>document.querySelector("#zoom-reset").textContent===z+"%",zoom);
       assert.equal(await p.locator("html").getAttribute("data-density"),zoom===90?"compact":"standard");
     }
     await btn("Assets").click();
     for(const label of ["Import workbook","Table Configuration","Export list"])assert.ok(await btn(label).isVisible());
     await btn("Run Ping").click();
     await btn("Select all matching").click();
     await btn("Submit targets").click();
     await preview();
     assert.deepEqual(await p.locator(".target-stats strong").allTextContents(),["5","2","1","2","2","2"]);
     assert.ok((await p.locator("#target-preview").innerText()).includes("IP address missing"));
     await shot("ping");
     await btn("Dashboard").click();
     const failed=p.locator('#dashboard-summary [data-status="Failed"]');
     await failed.click();
     await p.waitForSelector("#dashboard-body .dashboard-links");
     assert.equal(await failed.getAttribute("aria-pressed"),"true");
     assert.ok((await p.locator("#dashboard-body").innerText()).includes("Connection timed out"));
     assert.ok(await p.locator(".dashboard-links").first().evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
       el.getBoundingClientRect().right<=el.closest(".dashboard-table").getBoundingClientRect().right+1));
     await shot("dashboard");
     await btn("Retry").click();
     await preview();
     assert.ok((await p.locator("#target-preview").innerText()).includes("Lab-0"));
     await p.locator("#collection-sessions").selectOption("4");
     await shot("collector");
     await p.getByText("Advanced",{exact:true}).click();
     await p.locator("#collection-commands").fill("show clock");
     await btn("Add missing analysis commands").click();
     assert.ok((await p.locator("#collection-commands").inputValue()).startsWith("show clock\n"));
     await btn("Dashboard").click();
     await btn("View Analysis").first().click();
     await btn("Compare").click();
     await btn("Collect another snapshot").click();
     await preview();
     assert.equal(await p.evaluate(()=>scopes.collect.ids[0]===configView.asset),true);
     await btn("Change History").click();
     await p.waitForSelector('#history-results tbody tr');
     for (const [key,value] of [["via","Workbook import"],["site","HQ"],["company","OR"]]){
       await p.locator('[data-history-field="'+key+'"]').selectOption(value);
     }
     await p.locator('[data-history-field="since"]').fill("2026-12-19");
     await p.locator('[data-history-field="until"]').fill("2026-12-21");
     await p.waitForFunction(()=>document.querySelectorAll("#history-results tbody tr").length===2);
     await shot("history");
     await btn("Clear filters").click();
     await p.waitForFunction(()=>document.querySelectorAll("#history-results tbody tr").length===6);
     await btn("All Topology").click();
     await p.waitForSelector(".atlas-site");
     const selector=p.locator("[data-site-scope]");
     await selector.selectOption({label:"HQ"});
     assert.equal(await p.locator(".atlas-site").count(),2);
     await shot("topology");
     const wire=p.locator(".atlas-pair title").first();
     assert.match(await wire.textContent(),/Gi1\/0\/1/);
     await btn("Trace path").click();
     await p.locator("[data-from]").selectOption({label:"HQ"});
     await p.locator("[data-to]").selectOption({label:"East"});
     await btn("Find path").click();
     await p.waitForFunction(()=>document.querySelector(".atlas-info")?.textContent.includes("1 site link found"));
     await btn("Close trace").click();
     await p.locator(".atlas-toggle").filter({hasText:"HQ"}).click();
     await p.waitForSelector(".atlas-inner .net-window");
     await btn("Collapse all").click();
     assert.equal(await p.locator(".atlas-inner").count(),0);
     await p.locator("[data-all-sites]").click();
     assert.equal(await p.locator(".atlas-site").count(),4);
     await p.locator("[data-find]").fill("West");
     await p.locator("[data-find]").press("Enter");
     assert.equal(await p.locator(".atlas-site").count(),1);
     await btn("Assets").click();
     await p.locator("#site-filter").selectOption({label:"HQ"});
     await p.locator('[data-action="select-all-assets"]').click();
     await p.locator('[data-action="go-collect"]').click();
     await preview();
     assert.ok((await p.locator("#target-preview").innerText()).includes("HQ"));
     assert.deepEqual(await p.locator(".target-stats strong").allTextContents(),["2","1","1","0","1","1"]);
     await btn("Review targets").click();
     await p.locator('[data-action="scope-clear"]').click();
     await p.locator('[data-table-site="scope"]').selectOption({label:"West"});
     await p.locator('[data-action="scope-all"]').click();
     await btn("Use selected targets").click();
     await preview();
     assert.ok(await p.locator("#start-job").isDisabled());
     assert.deepEqual(jobs,[]);
     console.log("PASS workspace presets, tools, scope, dashboard, command append, compare, history, site focus and no remote jobs");
   } else if (process.argv.includes("--branding")) {
     assert.match(version,/^v0\.10\.0$/);
     assert.equal(await p.title(),"AssetStucked");
     const name=p.locator(".product-name");
     assert.equal(await name.textContent(),"AssetStucked");assert.ok(await name.isVisible());
     const logo=p.locator(".product-symbol");
     await logo.evaluate(el=>el.decode());
     assert.ok(await logo.evaluate(el=>el.naturalWidth>0&&el.getBoundingClientRect().right<el.closest(".sidebar").getBoundingClientRect().right));
     assert.ok(await name.evaluate(el=>el.getBoundingClientRect().right<=el.closest(".sidebar").getBoundingClientRect().right+1));
     const modes=["light","dark"];
     for(const mode of modes){
       await p.evaluate(v=>captureMode(v),mode);
       for(const tab of ["Dashboard","Assets","Change History","Batch Ping","Config Collector","Config Analysis","All Topology","Settings","Updates & Recovery"]){
         await btn(tab).click();
         assert.doesNotMatch(await p.locator("body").innerText(),/NodeLedger|AssetDeck|RackBeacon|NetStucked Assets/);
         assert.ok(await name.isVisible());
         if(tab==="Updates & Recovery"){
           await p.waitForFunction(()=>updater.info&&!updater.busy);
           assert.ok(await p.getByText("Automatic cache cleanup",{exact:true}).isVisible());
           assert.equal(await p.getByRole("button",{name:"Use cached build"}).count(),0);
           await p.evaluate(()=>{updater.info.rollback={version:"0.9.9",bytes:71886521,removed:123,skipped:0};view.innerHTML=updates();});
           assert.ok(await p.getByRole("button",{name:"Use cached build"}).isVisible());
           await p.evaluate(()=>{updater.info.rollback=null;view.innerHTML=updates();});
         }
         if(mode==="dark"){
           const session=await ctx.newCDPSession(p);
           const shot=await session.send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
           fs.writeFileSync(path.join(qa,tab.replaceAll(" ","-")+".png"),Buffer.from(shot.data,"base64"));
           await session.detach();
         }
       }
       await name.click();await p.waitForSelector("#asset-body");
       assert.equal(await p.evaluate(()=>state.screen),"assets");
       const session=await ctx.newCDPSession(p);
       const capture=await session.send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
       fs.writeFileSync(path.join(qa,"assets-"+mode+".png"),Buffer.from(capture.data,"base64"));
       await session.detach();
     }
     await p.evaluate(async()=>{window.testNames=[];saveDownload=(blob,name)=>window.testNames.push(name);await download(false);await download(true)});
     assert.deepEqual(await p.evaluate(()=>window.testNames),['AssetStucked-template.xlsx','AssetStucked-inventory.xlsx']);
     console.log(version,"PASS AssetStucked title, sidebar, 9 pages, both themes, report filenames");
   } else {
     const product=process.argv.includes("--legacy")?"NodeLedger":"AssetStucked";
     const manifest=path.resolve(qa,"../"+product+"-releases.json");
     const catalog=JSON.parse(fs.readFileSync(manifest,"utf8")).releases[0];
     const target=catalog.version;
     await btn("Updates & Recovery").click();
     await p.waitForFunction(()=>updater.info&&!updater.busy);
     const local=process.argv.includes("--local");
     p.setDefaultTimeout(120000);
     const result=await p.evaluate(async ({input,target})=>{
       const reply=await updateAction(input?"check":"github",input?{source:input}:{});
       const entry=reply?.snapshot?.catalog.find(v=>v.version===target);
       return {found:!!entry,bytes:entry?.bytes,action:entry?.action,error:updater.error};
     },{input:local?manifest:null,target});
     assert.ok(result.found,JSON.stringify(result));
     if(version==='v0.10.0' && !local){
       assert.equal(await p.evaluate(()=>updater.info.github),'pk-wrk-sea/AssetStucked');
       assert.equal(await p.locator('[data-action="update-github-token"]').count(),0);
     }
     const prepared=await p.evaluate(async v=>{
        const reply=await updateAction("stage",{version:v});
        return reply?.snapshot?.prepared||{error:updater.error};
     },target);
     assert.equal(prepared.sha256,catalog.sha256,JSON.stringify(prepared));
     assert.equal(prepared.bytes,catalog.bytes);
     await p.evaluate(()=>nativeUpdate("discard"));
     console.log(JSON.stringify({from:version,channel:local?"local":"GitHub",...result,...prepared,setup:"NOT RUN"}));
   }
   assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
