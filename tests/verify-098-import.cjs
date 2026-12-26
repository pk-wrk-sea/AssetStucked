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
   if(version==="v0.9.8"){
     const action=name=>p.locator('[data-action="'+name+'"]').first();
     const shot=async name=>{await p.waitForTimeout(150);await p.screenshot({path:path.join(qa,name+".png")});};
     const file=(name,data)=>({name,mimeType:"text/plain",buffer:Buffer.from(data)});
     const ip="192.0.2.95",host="LAB-SW-01";
     const cfg="hostname "+host+"\n!\ninterface Vlan11\n ip address "+ip+" 255.255.255.0\n!\nend";
     const ver="Cisco IOS XE Software, Version 17.09.04a\nCisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a";
     const inv='NAME: "Switch 1", DESCR: "Switch"\nPID: C9300-24T , VID: V03, SN: SAMPLE0001';
     const files=[file(ip+"_show_run.txt",cfg),file(ip+"_show_version.txt",ver),file(ip+"_show_inventory.txt",inv)];
     const start=async()=>{
       await btn("Assets").click();
       if(await action("add-row").count())await action("add-row").click();
       await btn("Import from Config").click();
     };
     const upload=async list=>{
       await p.locator("#bi-files").setInputFiles(list);
       await p.locator("#bi-list").waitFor({timeout:4500});
     };
     p.setDefaultTimeout(6500);
     try{
       await p.evaluate(()=>captureMode("dark"));
       await start();
       await shot("import-files");
       await upload([...files,file("broken.txt","No commands found"),file("192.0.2.45_branch.log","branch#sh run\nhostname Branch\nend\nbranch#")]);
       assert.equal(await p.locator(".bi-row").count(),3);
       assert.equal(await p.locator("[data-include]:checked").count(),2);
       await shot("review-batch");
       await btn("Close").click();
       assert.equal(await p.evaluate(()=>state.inventory.revision),0);
       await start();
       await upload(files);
       assert.equal(await p.locator('[data-edit="Serial"]').inputValue(),"SAMPLE0001");
       assert.equal(await p.locator('[data-use="Device_Type"]').isChecked(),false);
       await p.locator('[data-edit="Site"]').fill("LAB");
       await p.locator('[data-use="Brand"]').uncheck();
       await btn("Review changes").click();
       await btn("Back").click();
       assert.equal(await p.locator('[data-edit="Site"]').inputValue(),"LAB");
       await btn("Review changes").click();await btn("Confirm & Save").waitFor();
       await shot("confirm-asset");
       await btn("Confirm & Save").click();await btn("Open Config Analysis").click();
       await p.waitForFunction(()=>document.querySelector(".snapshot-notice")?.textContent.includes("Imported"));
       await shot("imported-analysis");
       const stored=await p.evaluate(()=>state.inventory.assets.at(-1));
       assert.equal(stored.values.Site,"LAB");assert.ok(!stored.values.Brand);
       await start();await upload(files);
       assert.equal(await p.locator("#bi-target").inputValue(),stored.id);
       await p.locator('[data-edit="Company"]').fill("EXAMPLE");
       await btn("Review changes").click();await btn("Confirm & Save").click();
       await btn("Done").click();
       assert.equal(await p.evaluate(()=>state.inventory.assets.at(-1).id),stored.id);
       assert.equal(await p.evaluate(()=>state.inventory.assets.at(-1).values.Company),"EXAMPLE");
       assert.equal(await p.evaluate(async()=> (await api("config/history",{asset:state.inventory.assets.at(-1).id})).length),2);
       await start();await upload(files);
       await p.locator("#bi-target").selectOption("new");
       await btn("Review changes").click();
       await p.locator("#bi-ack").waitFor();
       assert.ok(await btn("Confirm & Save").isDisabled());
       await p.locator("#bi-ack").check();
       assert.ok(await btn("Confirm & Save").isEnabled());
       await btn("Close").click();
       await start();
       await upload([file("device.txt","hostname WAN01\ninterface Loopback0\n ip address 192.0.2.12 255.255.255.255\ninterface Vlan10\n ip address 192.0.2.13 255.255.255.0\nend"),file("192.0.2.14_SW.txt","hostname EDGE14\nend")]);
       assert.equal(await p.locator('[data-edit="IP Address"]').inputValue(),"");
       await p.locator("#bi-ip-options").selectOption("192.0.2.13");
       await btn("Select ready").click();
       assert.equal(await p.locator("[data-include]:checked").count(),2);
       await btn("Review changes").click();await btn("Confirm & Save").click();await btn("Done").click();
       assert.deepEqual(await p.evaluate(()=>state.inventory.assets.slice(-2).map(a=>a.values["IP Address"])),["192.0.2.13","192.0.2.14"]);
       await start();
       const stack=inv+'\nNAME: "Switch 2", DESCR: "Switch"\nPID: C9300-24T , VID: V03, SN: SAMPLE0002';
       await upload([file("192.0.2.65_stack.log","stack#show running-config\nhostname stack\nend\nstack#show inventory\n"+stack+"\nstack#")]);
       await p.locator("#bi-member").selectOption({index:2});
       await p.waitForFunction(()=>document.querySelector('[data-edit="Serial"]')?.value==="SAMPLE0002");
       await btn("Close").click();
       console.log("PASS multiple interface IP selection, batch apply and stack choice.");
       await start();
       const transcript=[
         "HQ#show run","hostname HQ","interface Vlan20"," description # link",
         " ip address 192.0.2.209 255.255.255.0","!","interface Vlan30"," description >>> data","end",
         "HQ#show ip ospf neighbor","Neighbor ID Dead Time","192.0.2.41 00:00:36",
         "HQ#show inventory",'NAME: "Chassis 1 C6807-XL", DESCR: "Chassis"',"PID: C6807-XL, VID: V01, SN: LAB-CHASSIS",
         "          ","HQ#how interfaces status","   ^","% Invalid input detected at '^' marker.",
         "HQ#show version","Cisco IOS Software, Switch Software (SAMPLE_IOS), Version 15.2","Processor board ID LAB-BOARD",
         "HQ#show power inline","%No inline power card on switch",
         "HQ#sh ip ospf neighbor","Neighbor ID Dead Time","192.0.2.41 00:00:25","HQ#"
       ].join("\r\n");
       await upload([file("HQ_192.0.2.209.txt",transcript)]);
       assert.equal(await p.locator('[data-edit="Serial"]').inputValue(),"LAB-CHASSIS");
       const stats=p.locator(".bi-report summary");
       assert.match(await stats.innerText(),/4 used/);
       assert.match(await stats.innerText(),/1 repeated/);
       assert.match(await stats.innerText(),/2 skipped/);
       assert.match(await stats.innerText(),/2 interfaces/);
       await stats.click();
       assert.match(await p.locator(".bi-report-body").innerText(),/No inline power card/);
       await shot("review-081");
       await btn("Review changes").click();await btn("Confirm & Save").click();await btn("Open Config Analysis").click();
       await stats.waitFor();
       await stats.click();
       assert.match(await p.locator(".bi-report-body").innerText(),/Kept Line 2/);
       assert.equal(await p.evaluate(()=>configView.overview.interfaces.length),2);
       await shot("analysis-081");
       console.log("PASS protected import summary in preview and Config Analysis, chassis SN, repeat and error details.");
       console.log("PASS WebView2 batch, grouped commands, reject/cancel, selective add, update, snapshot history, duplicate confirmation.");
     }catch(e){
       console.log("Modal error",await p.locator(".modal-error").allTextContents(),errors);
       await shot("failure");throw e;
     }
   }else{
     assert.equal(version,"v0.9.4");
     await btn("Updates & Recovery").click();
     await p.waitForFunction(()=>updater.info&&!updater.busy);
     const local=process.argv.includes("--local");
     const result=await p.evaluate(async input=>{
       const reply=await updateAction(input?"check":"github",input?{source:input}:{});
       const entry=reply?.snapshot?.catalog.find(v=>v.version==="0.9.7");
       return {bytes:entry?.bytes,action:entry?.action,error:updater.error};
     },local?path.resolve(qa,"../NodeLedger-releases.json"):null);
     assert.equal(result.action,"Update",JSON.stringify(result));
     const prepared=await p.evaluate(async()=>{
       const reply=await updateAction("stage",{version:"0.9.7"});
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
