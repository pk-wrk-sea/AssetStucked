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
   p.on("response",r=>{if(r.status()>=400)console.log("HTTP",r.status(),new URL(r.url()).pathname);});
   const errors=[];p.on("pageerror",e=>errors.push(e.message));
   p.on("response",r=>{if(r.status()>=400) console.log("Unexpected response",r.status(),new URL(r.url()).pathname)});
   p.setDefaultTimeout(20000);
   await p.waitForURL("http://127.0.0.1:*/**");
   const btn=name=>p.getByRole("button",{name,exact:true});
   const version=await p.locator("#app-version").textContent();
   const qa=process.env.NODELEDGER_QA_OUTPUT;
   if(version==="v0.9.5"){
     const action=name=>p.locator('[data-action="'+name+'"]').first();
     const shot=async name=>{await p.waitForTimeout(150);await p.screenshot({path:path.join(qa,name+".png")});};
     const bounds=async root=>{
       const dims=await p.evaluate(sel=>["username","password","backupUsername","backupPassword"].map(n=>{
         const r=document.querySelector(sel+" [name="+n+"]").getBoundingClientRect();return [r.y,r.width,r.height]}),root);
       console.log(root,JSON.stringify(dims));
       for(const j of [0,2])for(const k of [0,1,2])assert(Math.abs(dims[j][k]-dims[j+1][k])<=1);
     };
     const ready=()=>p.waitForSelector("#ix-grid tbody tr");
     p.on("console",msg=>{if(msg.type()==="error") console.log(msg.text().slice(0,140),msg.location().url.split("?")[0]);});
     try{
       await btn("Config Collector").click();
       await shot("credentials");await bounds("#job-form");
       await p.evaluate(()=>{state.jobs.collect={done:true,kind:"collect",trust:[],finished:0,total:0,id:"qa",connection:{protocol:"SSH",port:22},results:[]};state.retrySelection=new Set(["key"]);retryDialog();});
       await bounds("#retry-collect-form");await shot("retry");await btn("Close").click();
       await btn("Dashboard").click();await shot("dashboard");
       await btn("Config Analysis").click();await btn("BPDU Guard Advisor").click();await ready();await shot("advisor");
       await p.locator('[data-ix="status"]').selectOption("Recommended");
       await action("insight-all").click();await action("insight-generate").click();
       await p.locator("#ix-verified").check();assert.match(await p.locator("#dialog pre").textContent(),/spanning-tree bpduguard enable/);
       await btn("Close").click();
       await p.evaluate(()=>{window.qaSaved=[];saveDownload=async(blob,name)=>{window.qaSaved.push([name,[...new Uint8Array(await blob.arrayBuffer()).slice(0,3)],await blob.text()])};});
       await action("insight-export").click();
       await p.waitForFunction(()=>window.qaSaved.length);
       const csv=await p.evaluate(()=>window.qaSaved[0]);
       assert.deepEqual(csv[1],[239,187,191]);assert.match(csv[2],/Recommended/);
       await action("insight-details").click();await ready();await shot("history");
       await p.locator("#mode").click();
       await btn("Hardware Inventory").click();await ready();await shot("hardware");
       await action("insight-details").click();await ready();await shot("parts");
       await btn("Member tree").click();await p.locator(".ix-branch").first().waitFor();await btn("Close").click();
       await p.locator('[data-k="missing"]').click();await ready();
       await p.locator("#ix-grid input[data-row]").first().check();await action("insight-confirm").click();await action("insight-apply").click();await p.waitForFunction(()=>!document.querySelector("#dialog").open);await ready();
       assert.equal(await p.evaluate(()=>state.inventory.revision),3);
       await btn("Bulk inventory review").click();await ready();await shot("review");
       await action("insight-confirm").click();await action("insight-apply").click();await p.waitForFunction(()=>!document.querySelector("#dialog").open);await ready();
       assert.equal(await p.evaluate(()=>state.inventory.revision),4);
       await btn("Config Collector").click();
       await p.evaluate(async()=>{
         const asset=state.inventory.assets.find(x=>x.values["IP Address"]==="192.0.2.20");
         const snap=(await api("config/history",{asset:asset.id}))[0];
         state.jobs.collect={done:true,kind:"collect",connection:{protocol:"SSH",port:22},id:"qa2",results:[{status:"Collected",ip:"192.0.2.20",label:"Test",snapshotId:snap.id,assetIds:[asset.id],key:"a",detail:"Collected",time:snap.capturedAt}],trust:[],total:1,finished:1};
         renderJob(true);
       });
       await btn("Review inventory updates").click();await ready();
       assert.match(await p.locator(".ix-note").textContent(),/Current collection/);
       console.log("PASS WebView2 fields, themes, history, CSV, config preview, hardware addition, bulk review");
     }catch(e){console.log(errors,await p.locator("#toast").innerText().catch(()=>""));await shot("failure");throw e;}

   }else{
     assert.equal(version,"v0.9.4");
     await btn("Updates & Recovery").click();
     await p.waitForFunction(()=>updater.info&&!updater.busy);
     const local=process.argv.includes("--local");
     const result=await p.evaluate(async input=>{
       const reply=await updateAction(input?"check":"github",input?{source:input}:{});
       const entry=reply?.snapshot?.catalog.find(v=>v.version==="0.9.5");
       return {bytes:entry?.bytes,action:entry?.action,error:updater.error};
     },local?path.resolve(qa,"../NodeLedger-releases.json"):null);
     assert.equal(result.action,"Update",JSON.stringify(result));
     const prepared=await p.evaluate(async()=>{
       const reply=await updateAction("stage",{version:"0.9.5"});
       return reply?.snapshot?.prepared||{error:updater.error};
     });
     const catalog=JSON.parse(fs.readFileSync(path.resolve(qa,"../NodeLedger-releases.json"),"utf8")).releases[0];
     assert.equal(prepared.sha256,catalog.sha256,JSON.stringify(prepared));
     assert.equal(prepared.bytes,catalog.bytes);
     await p.evaluate(()=>nativeUpdate("discard"));
     console.log(JSON.stringify({from:version,channel:local?"local":"GitHub",...result,...prepared,setup:"NOT RUN"}));
   }
   assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
