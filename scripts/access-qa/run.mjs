import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [root, mongod] = process.argv.slice(2);
assert.match(path.basename(root), /^agencyos-access-qa\.[A-Za-z0-9]+$/);
const app = path.join(root, "app");
const baseEnv = { PATH: process.env.PATH, HOME: path.join(root, "home"), TMPDIR: root };
const children = [];
const port = () => new Promise((resolve, reject) => {
  const socket = createServer();
  socket.on("error", reject);
  socket.listen(0, "127.0.0.1", () => { const n = socket.address().port; socket.close(() => resolve(n)); });
});
const start = (binary, args, env, name) => {
  const log = createWriteStream(path.join(root, name + ".log"), { mode: 0o600 });
  const child = spawn(binary, args, { cwd: app, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  child.once("exit", () => log.end());
  child.once("error", () => log.end());
  children.push(child);
  return child;
};
const stop = async () => {
  for (const p of [...children].reverse()) {
    if (!p.pid || p.exitCode !== null || p.signalCode !== null) continue;
    try { process.kill(-p.pid, "SIGTERM"); } catch { continue; }
    await Promise.race([new Promise(resolve => p.once("exit", resolve)), delay(4000, null, {ref:false})]);
    if (p.exitCode === null && p.signalCode === null) try { process.kill(-p.pid, "SIGKILL"); } catch {}
  }
};
let cleanup;
async function run() {
  const fixtureFile = path.join(app, "src/lib/auth/seed-users.ts");
  const original = await fs.readFile(fixtureFile, "utf8");
  const marker = "  {\n    id: \"user-client\",";
  assert.equal(original.split(marker).length, 2, "Seed structure changed; stop without starting");
  const secondary = { id:"qa-other-operator", email:"qa-other-operator@example.test",
    password:randomBytes(32).toString("hex"), role:"agent-operator",
    tenantId:"qa-tenant-b", name:"Fictional other-tenant operator" };
  await fs.writeFile(fixtureFile, original.replace(marker, `  ${JSON.stringify(secondary)},\n${marker}`));
  const mongoPort = await port(), appPort = await port();
  const base = `http://127.0.0.1:${appPort}`;
  const database = "agencyos_access_test_" + randomBytes(6).toString("hex");
  const uri = `mongodb://127.0.0.1:${mongoPort}/${database}?replicaSet=isolatedQA&directConnection=true`;
  const mongoose = (await import(pathToFileURL(path.join(app, "node_modules/mongoose/index.js")).href)).default;
  start(mongod, ["--dbpath",path.join(root,"db"),"--bind_ip","127.0.0.1","--port",String(mongoPort),
    "--replSet","isolatedQA","--nounixsocket","--wiredTigerCacheSizeGB","0.25"], baseEnv, "mongo");
  const c = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS:15000 });
  cleanup = () => c.close();
  await c.connect();
  const admin = c.db("admin");
  await admin.command({ replSetInitiate: { _id:"isolatedQA", members:[{_id:0,host:`127.0.0.1:${mongoPort}`}] }});
  for (let n=0;;n++) {
    if ((await admin.command({ hello:1 })).isWritablePrimary) break;
    if (n===100) throw new Error("Disposable Mongo did not become primary");
    await delay(200);
  }
  start(process.execPath,[path.join(app,"node_modules/next/dist/bin/next"),"dev","--hostname","127.0.0.1","--port",String(appPort)],{
    ...baseEnv, NODE_ENV:"development", NEXT_TELEMETRY_DISABLED:"1", AUTH_URL:base,
    AUTH_SECRET:randomBytes(32).toString("hex"), AGENCYOS_ENABLE_DEMO_AUTH:"true",
    AGENCYOS_DRY_RUN_WORKFLOW:"true", MONGODB_URI:uri,
  },"next");
  for(let n=0;;n++){
    try { if ((await fetch(base+"/api/auth/csrf",{signal:AbortSignal.timeout(6000)})).ok) break; } catch {}
    if(n===45)throw Error("Loopback Next.js did not start");
    await delay(400);
  }
  const browser = () => {
    const jar = new Map();
    return async (route, options={}) => {
      assert.ok(route.startsWith("/")&&!route.startsWith("//"));
      const headers = new Headers(options.headers);
      if(jar.size) headers.set("cookie",[...jar].map(([k,v])=>k+"="+v).join("; "));
      const res=await fetch(base+route,{...options,headers,redirect:"manual",signal:AbortSignal.timeout(60000)});
      for(const c of res.headers.getSetCookie()){const pair=c.split(";")[0];const eq=pair.indexOf("=");if(eq>0)jar.set(pair.slice(0,eq),pair.slice(eq+1));}
      return res;
    };
  };
  const login = async ({ email,password,role,tenantId }) => {
    const request=browser(), csrf=await (await request("/api/auth/csrf")).json();
    const res=await request("/api/auth/callback/credentials",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({ email,password,csrfToken:csrf.csrfToken,callbackUrl:base+"/dashboard" })});
    assert.equal(res.status,302,"Auth.js did not return a redirect");
    const session=await (await request("/api/auth/session")).json();
    assert.equal(session?.user?.role,role);assert.equal(session?.user?.tenantId,tenantId);
    return request;
  };
  const owner=await login({email:"operator@agencyos.local",password:"operator-dev",role:"agent-operator",tenantId:"tenant-default"});
  const portal=await login({email:"client@agencyos.local",password:"client-dev",role:"client",tenantId:"tenant-default"});
  const cross=await login(secondary);
  const anon=browser();
  const post=(request,url,body)=>request(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const status=async(request,code,label)=>{const response=await request;assert.equal(response.status,code,label);return await response.json();};
  const created=await status(post(owner,"/api/clients",{name:"Fictional access test lead",contactEmail:"access-owner@example.test"}),201,"Owner create");
  assert.match(created.id,/^[0-9a-f]{24}$/);
  const endpoint=`/api/clients/${created.id}/workflow`, runId=randomUUID();
  const testInput={operation:"start",runId,leadScore:45};
  await status(post(anon,endpoint,testInput),401,"Anonymous workflow start");
  await status(post(portal,endpoint,testInput),403,"Signed-in client workflow start");
  await status(cross(`/api/clients/${created.id}`),404,"Other tenant client read");
  await status(post(cross,endpoint,testInput),404,"Other tenant workflow start");
  const db=c.db(database);
  assert.equal(await db.collection("clientpipelineruns").countDocuments({runId}),0);
  assert.equal(await db.collection("policygates").countDocuments({}),0);
  const started=await status(post(owner,endpoint,testInput),200,"Owner workflow control");
  assert.equal(started.gates.length,1);const gateId=started.gates[0].id;
  const read=endpoint+`?runId=${runId}`;
  await status(owner(read),200,"Owner workflow read");
  await status(portal(read),403,"Signed-in client workflow read");
  await status(cross(read),404,"Other tenant workflow read");
  await status(post(cross,endpoint,{operation:"resume",runId}),404,"Other tenant workflow resume");
  const decision=`/api/policy-gates/${gateId}/decision`;
  await status(post(portal,decision,{decision:"deny"}),403,"Signed-in client denial attempt");
  await status(post(cross,decision,{decision:"deny"}),404,"Other-tenant denial attempt");
  const gate=await db.collection("policygates").findOne({_id:new mongoose.Types.ObjectId(gateId)});
  assert.equal(gate.status,"pending");assert.equal(gate.effectRan,false);assert.equal(gate.tenantId,"tenant-default");
  assert.equal(await db.collection("clientpipelineruns").countDocuments({runId}),1);
  assert.equal(await db.collection("policygates").countDocuments({}),1);
  assert.equal(await db.collection("agentactionlogs").countDocuments({ tenantId:"qa-tenant-b" }),0);
  console.log("PASS: real Auth.js sessions; anonymous 401, signed-in client 403, another tenant's read/start/resume/decision 404; owner 200; denied attempts added no run, gate or other-tenant audit; fixture gate stayed pending with zero effects.");
}
try { await run(); }
finally { await cleanup?.().catch(()=>{}); await stop(); }
