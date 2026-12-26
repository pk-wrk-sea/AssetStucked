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
   if (process.argv.includes("--branding")) {
     assert.match(version,/^v0\.9\.10$/);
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
       for(const tab of ["Dashboard","Assets","Data Changed","Batch Ping","Config Collector","Config Analysis","All Topology","Settings","Updates & Recovery"]){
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
     if(version==='v0.9.10' && !local){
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
