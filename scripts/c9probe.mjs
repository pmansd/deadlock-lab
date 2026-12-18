import { decodeTurboStream } from "./turbo-stream.mjs";
const B="https://www.deadfrag.com"; const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function data(p){await sleep(350);const r=await fetch(B+p,{headers:{"user-agent":"deadlock-lab probe"}});if(!r.ok)throw new Error(r.status+" "+p);return decodeTurboStream(await r.text());}
const heroes=await (await fetch("https://api.deadlock-api.com/v1/assets/heroes?language=english&only_active=true")).json();
const HN=Object.fromEntries(heroes.map(h=>[h.id,h.name]));
const since=Date.parse("2026-11-01");
let found=[];
for(let page=1;page<=8;page++){
  const d=(await data(`/series.data?page=${page}`))["routes/series"].data;
  const events=Object.fromEntries((d.events||[]).map(e=>[e.id,e.name]));
  let old=false;
  for(const s of d.seriesResult.items){
    if(new Date(s.startTime).getTime()<since){old=true;continue;}
    if(s.status==="scheduled")continue;
    found.push({s,ev:events[s.eventId]||s.eventId});
  }
  if(old)break;
}
for(const {s,ev} of found){
  const first=await data(`/series/${s.id}/match/1.data`);
  const L=first["routes/series.$id.layout"].data;
  const t1=L.team1?.name, t2=L.team2?.name;
  if(!/cloud ?9|c9/i.test((t1||"")+" "+(t2||"")))continue;
  console.log(`\n### ${new Date(s.startTime).toISOString().slice(0,10)} ${ev} | ${t1} vs ${t2} | series ${s.id}`);
  for(const sm of L.seriesMatches||[]){
    if(sm.status!=="completed")continue;
    const root=sm.gameNumber===1?first:await data(`/series/${s.id}/match/${sm.gameNumber}.data`);
    const g=root["routes/series.$id.match.$gameNumber"].data;
    if(!g.players?.length){console.log(` G${sm.gameNumber}: no data`);continue;}
    // map team index (0/1) to team name via playerTeams + accounts
    if(!globalThis._dbg){globalThis._dbg=1; console.log('DBG accounts', JSON.stringify(g.accounts).slice(0,700)); console.log('DBG playerTeams', JSON.stringify(g.playerTeams).slice(0,500)); console.log('DBG ids', g.seriesMatchTeam1Id, g.seriesMatchTeam2Id, JSON.stringify(sm).slice(0,300)); console.log('DBG player0', JSON.stringify(g.players[0]).slice(0,200));}
    const teamOf={};
    const accTeam=(acc)=>{ const a=Array.isArray(g.accounts)?g.accounts.find(x=>x.accountId===acc||x.account_id===acc||x.steamAccountId===acc):g.accounts?.[acc]; const tid=a&&(a.teamId??a.team_id??a.rosterTeamId); return tid!=null?(g.playerTeams?.[tid]?.name):null; };
    for(const p of g.players){ const n=accTeam(p.accountId); if(n) teamOf[p.team]=n; }
    const c9=Object.entries(teamOf).find(([k,v])=>/cloud ?9|c9/i.test(v||""))?.[0];
    const side=t=>(String(t)===c9?"C9":"OPP");
    const picks=t=>g.players.filter(p=>p.team==t).map(p=>HN[p.heroId]||p.heroId).join(", ");
    const bans=(g.bans||[]).sort((a,b)=>a.seq-b.seq).map(b=>`${b.seq}:${side(b.team)}-${HN[b.heroId]||b.heroId}`).join(" ");
    const win=side(g.match.winningTeam);
    const allHeroes=g.players.map(p=>HN[p.heroId]);
    const harrow= allHeroes.includes("Nurse Harrow")? (g.players.find(p=>HN[p.heroId]==="Nurse Harrow").team==c9?"C9 picked":"OPP picked") : ((g.bans||[]).some(b=>HN[b.heroId]==="Nurse Harrow")?"banned":"not picked");
    console.log(` G${sm.gameNumber} winner=${win} harrow=${harrow}\n   C9: ${picks(c9)}\n   OPP(${teamOf[c9==="0"?1:0]}): ${picks(c9==="0"?1:0)}\n   bans: ${bans}`);
  }
}
