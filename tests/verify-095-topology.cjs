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
   if(version==="v0.9.5"){
     await btn("All Topology").click();
     await p.locator(".atlas-site").first().waitFor();
     await btn("Full screen").click();await btn("Exit full screen").waitFor();
     await btn("Trace path").click();
     await p.locator("[data-from]").selectOption("src");
     await p.locator("[data-to]").selectOption("end");await btn("Find path").click();
     await p.waitForFunction(()=>document.querySelector(".atlas-info")?.textContent.includes("2 site links"));
     await p.locator(".atlas-hop").last().click();
     assert.match(await p.locator(".atlas-evidence").innerText(),/FULL/);
     await p.screenshot({path:path.join(qa,"native-routing.png")});
     await btn("Exit full screen").click();await btn("Full screen").waitFor();
     console.log("PASS: 0.9.5 WebView, fullscreen, trace and OSPF evidence.");
   }
   assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
