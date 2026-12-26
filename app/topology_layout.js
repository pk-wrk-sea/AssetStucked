"use strict";
// Lay out connected components separately. In breadth-first order, a link can
// cross at most one column boundary. Same-tier links use the outside gutter.
function arrangeSites(sites,pairs,expanded,previous=new Map(),startKey=""){
  const adjacent=new Map(sites.map(s=>[s.key,new Set()]));
  for(const p of pairs){adjacent.get(p.a).add(p.b);adjacent.get(p.b).add(p.a);}
  const order=sites.map(s=>s.key).sort((a,b)=>Number(b===startKey)-Number(a===startKey)||adjacent.get(b).size-adjacent.get(a).size);
  const seen=new Set(),boxes=new Map();
  let x=24,y=24,maxX=0,rowH=0;
  const W=k=>expanded.has(k)?940:208,H=k=>expanded.has(k)?730:Math.max(88,28+adjacent.get(k).size*15);
  const rank=k=>previous.get(k)?.y??Infinity;
  for(const start of order){
    if(seen.has(start)||!adjacent.get(start).size)continue;
    const layers=[[start]];seen.add(start);
    for(let i=0;i<layers.length;i++){
      const next=[];
      for(const id of layers[i])for(const peer of adjacent.get(id)){
        if(!seen.has(peer)){seen.add(peer);next.push(peer);}
      }
      if(next.length){
        const positions=new Map(layers[i].map((k,index)=>[k,index]));
        const mean=k=>{const a=[...adjacent.get(k)].filter(j=>positions.has(j));return a.reduce((n,j)=>n+positions.get(j),0)/a.length;};
        next.sort((a,b)=>mean(a)-mean(b)||rank(a)-rank(b)||a.localeCompare(b));
        layers.push(next);
      }
    }
    const widths=layers.map(list=>Math.max(...list.map(W)));
    const heights=layers.map(list=>list.reduce((n,k)=>n+H(k)+28,0));
    const gaps=layers.map((list,i)=>i===layers.length-1&&!list.some(k=>[...adjacent.get(k)].some(j=>list.includes(j)))?24:
      Math.max(194,144+16*list.reduce((n,k)=>n+adjacent.get(k).size,0)));
    const width=widths.reduce((n,w,i)=>n+w+gaps[i],0),height=Math.max(...heights);
    if(x>24&&x+width>2900){x=24;y+=rowH+45;rowH=0;}
    layers.forEach((list,col)=>{
      let top=y+Math.round((height-heights[col])/2);
      for(const id of list){
        boxes.set(id,{id,x,y:top,w:W(id),h:H(id),right:x+widths[col]});
        top+=H(id)+28;
      }
      x+=widths[col]+gaps[col];
    });
    maxX=Math.max(x,maxX);rowH=Math.max(rowH,height);
  }
  const isolated=order.filter(k=>!adjacent.get(k).size);
  y+=rowH+(rowH?58:0);x=24;rowH=0;
  const boundary=y;
  if(isolated.length)y+=48;
  for(const id of isolated){
    if(x>24&&x+W(id)>2650){x=24;y+=rowH+28;rowH=0;}
    boxes.set(id,{id,x,y,w:W(id),h:H(id)});
    rowH=Math.max(rowH,H(id));x+=W(id)+28;maxX=Math.max(maxX,x);
  }
  return {boxes,adjacent,isolated,boundary,width:Math.max(520,maxX),height:y+rowH+30};
}


function traceSites(pairs, from, to){
  // A trace follows saved adjacencies. Default-only evidence is directional.
  const adjacency=new Map();
  for(const pair of pairs)for(const key of [pair.a,pair.b]){
    if(!adjacency.has(key))adjacency.set(key,[]);
    adjacency.get(key).push(pair);
  }
  const q=[{key:from,vrf:"",prev:null}],known=new Set();
  for(let i=0;i<q.length;i++){
    const here=q[i];
    if(here.key===to){
      const steps=[];
      for(let cur=here;cur.prev;cur=cur.prev)steps.push({pair:cur.pair,from:cur.prev.key,to:cur.key,via:cur.via});
      return steps.reverse();
    }
    for(const pair of adjacency.get(here.key)||[]){
      const peer=pair.a===here.key?pair.b:pair.a;
      const rank=row=>row.protocol==="default"?3:Object.keys(row.seen||{}).length===2?0:1;
      for(const row of pair.links.slice().sort((a,b)=>rank(a)-rank(b))){
        if(row.protocol==="default"&&row.a!==here.key)continue;
        if(here.vrf&&row.vrf&&row.vrf!==here.vrf)continue;
        const vrf=here.vrf||row.vrf||"",id=JSON.stringify([peer,vrf]);
        if(known.has(id)||peer===from)continue;
        known.add(id);q.push({key:peer,vrf,prev:here,pair,via:row});
      }
    }
  }
  return null;
}
function makeGrid(xs,ys,rects,booked) {
  const n=xs.length, size=n*ys.length;
  const ix=new Map(xs.map((v,i)=>[v,i])), iy=new Map(ys.map((v,i)=>[v,i]));
  const east=new Uint8Array(size), south=new Uint8Array(size);
  for (let y=0;y<ys.length;y++) for (let x=0;x<n;x++) {
    const at=y*n+x,v=xs[x],w=ys[y];
    if (x+1<n) east[at]=!rects.some(r=>w>r.t&&w<r.b&&v<r.r&&xs[x+1]>r.l);
    if (y+1<ys.length) south[at]=!rects.some(r=>v>r.l&&v<r.r&&w<r.b&&ys[y+1]>r.t);
  }
  const node=([x,y])=>iy.get(y)*n+ix.get(x);
  const point=id=>[xs[id%n],ys[Math.floor(id/n)]];
  const linkKey=(a,b)=>Math.min(a,b)*size+Math.max(a,b);
  const near=(list,value,index)=>[-5,-4,-3,-2,-1,1,2,3,4,5].map(offset=>index+offset)
    .filter(other=>other>=0&&other<list.length&&Math.abs(list[other]-value)<13);
  const nearX=xs.map((value,index)=>near(xs,value,index)), nearY=ys.map((value,index)=>near(ys,value,index));
  function lanePenalty(id,next,direction,occupied,step){
    const [x,y]=point(id),[u,v]=point(next);
    for(const {start:[a,b],end:[c,d]} of booked){
      if(Math.min(x,u)>Math.max(a,c)+13||Math.max(x,u)<Math.min(a,c)-13||
         Math.min(y,v)>Math.max(b,d)+13||Math.max(y,v)<Math.min(b,d)-13)continue;
      if((direction===0)===(b===d))return 55+step*3;
      if(Math.min(x,u)<=Math.max(a,c)&&Math.max(x,u)>=Math.min(a,c)&&
         Math.min(y,v)<=Math.max(b,d)&&Math.max(y,v)>=Math.min(b,d))return 45;
    }
    const perp=direction===0?n:1;
    if(occupied.has(linkKey(id,id+perp))||occupied.has(linkKey(id,id-perp)))return 52;
    if(occupied.has(linkKey(id,next)))return 44+step*2;
    if(direction===0){
      if(nearY[Math.floor(id/n)].some(row=>occupied.has(linkKey(row*n+id%n,row*n+next%n))))return 30+step*.9;
    }else if(nearX[id%n].some(col=>occupied.has(linkKey(Math.floor(id/n)*n+col,Math.floor(next/n)*n+col))))return 30+step*.9;
    return 0;
  }
  function clearBends(points,occupied){
    const keys=[];
    for(let i=1;i<points.length;i++){
      const last=node(points[i]);
      for(let j=node(points[i-1]);j!==last;){
        const direction=Math.floor(j/n)===Math.floor(last/n)?0:1;
        const next=j+Math.sign(last-j)*(direction?n:1);
        const index=Math.min(j,next);
        if(!(direction?south:east)[index]||lanePenalty(j,next,direction,occupied,1))return false;
        keys.push(linkKey(j,next));j=next;
      }
    }
    for(const k of keys)occupied.add(k);
    return true;
  }
  return {find(start,end,occupied,bends) {
    if(bends&&clearBends([start,...bends,end],occupied))return [start,...bends,end];
    const a=node(start),b=node(end), dist=new Float64Array(size*2), prev=new Int32Array(size*2);
    dist.fill(Infinity);prev.fill(-1);
    const heap=[];
    function add(key,priority) {
      let i=heap.length;
      heap.push([key,priority]);
      while(i) {
        const p=(i-1)>>1;
        if(heap[p][1]<=priority) break;
        heap[i]=heap[p];i=p;
      }
      heap[i]=[key,priority];
    }
    function pop() {
      const head=heap[0], tail=heap.pop();
      if (!heap.length) return head;
      let i=0;
      while(2*i+1<heap.length) {
        let j=2*i+1;
        if(j+1<heap.length&&heap[j+1][1]<heap[j][1]) j++;
        if(heap[j][1]>=tail[1]) break;
        heap[i]=heap[j];i=j;
      }
      heap[i]=tail;return head;
    }
    const heuristic=id=>Math.abs(xs[id%n]-end[0])+Math.abs(ys[Math.floor(id/n)]-end[1]);
    dist[a*2]=0;add(a*2,heuristic(a));
    while(heap.length) {
      const [state,priority]=pop(), id=state>>1, dir=state&1;
      if(priority>dist[state]+heuristic(id)+.0001) continue;
      if(id===b) {
        const chain=[];
        for(let current=state;current!==-1;current=prev[current]) chain.push(current>>1);
        for(let i=1;i<chain.length;i++) occupied.add(linkKey(chain[i-1],chain[i]));
        return chain.reverse().map(point);
      }
      const x=id%n,y=Math.floor(id/n);
      const neighbors=[east[id] ? id+1 : -1,x && east[id-1] ? id-1 : -1,
        south[id] ? id+n : -1,y && south[id-n] ? id-n : -1];
      for (let i=0;i<4;i++) {
        const next=neighbors[i];
        if (next<0) continue;
        const direction=i<2?0:1, key=next*2+direction;
        const step=Math.abs(xs[next%n]-xs[x])+Math.abs(ys[Math.floor(next/n)]-ys[y]);
        const cost=dist[state]+step+(direction!==dir?16:0)+lanePenalty(id,next,direction,occupied,step);
        if(cost>=dist[key]) continue;
        dist[key]=cost;prev[key]=state;add(key,cost+heuristic(next));
      }
    }
    return null;
  }};
}
function simplify(points) {
  const line=[];
  for (const point of points) {
    const a=line.at(-2), b=line.at(-1);
    if (b && point[0]===b[0] && point[1]===b[1]) continue;
    if (a && ((a[0]===b[0] && b[0]===point[0]) || (a[1]===b[1] && b[1]===point[1]))) line.pop();
    line.push(point);
  }
  return line;
}

function routeRemaining({xs,ys,obstacles,booked,output,anchors,bends}){
  const paths=[], occupied=new Set();
  if(xs.size*ys.size>1500000)return paths;
  const grid=makeGrid([...xs].sort((a,b)=>a-b),[...ys].sort((a,b)=>a-b),obstacles,booked);
  for(const edge of output){
    const a=anchors.get(edge.id+"a"),b=anchors.get(edge.id+"b");
    const chain=grid.find(a.outer,b.outer,occupied,bends.get(edge.id));
    if(!chain)continue;
    const points=simplify([a.pin,...chain,b.pin]);
    paths.push({edge,points,segments:points.slice(1).map((end,i)=>({start:points[i],end,jumps:[]}))});
  }
  return paths;
}
if(typeof document==="undefined")self.onmessage=({data})=>{
  if(data.site){self.postMessage(routeRemaining(data));return;}
  const {sites,pairs,expanded,previous,id,startKey}=data;
  self.postMessage({id,plan:arrangeSites(sites,pairs,expanded,previous,startKey)});
};
