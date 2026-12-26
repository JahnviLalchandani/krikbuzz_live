import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {WebSocketServer,WebSocket} from 'ws';
import rateLimit from 'express-rate-limit';
import {User,Ball,Prediction,Chat} from './models.js';
import {makeCommentary,moderate,answerQuestion} from './ai.js';

const PORT=process.env.PORT||4000, JWT_SECRET=process.env.JWT_SECRET;
if(!JWT_SECRET) throw new Error('JWT_SECRET is required');
const app=express(); app.use(cors({origin:process.env.CLIENT_ORIGIN||true})); app.use(express.json({limit:'20kb'}));
const server=http.createServer(app); const wss=new WebSocketServer({noServer:true});
const clients=new Map(); // matchId -> Set<WebSocket>
const matchState={demo:{seq:0,innings:1,over:0,ball:0,runs:0,wickets:0,overRuns:0}};
const players=['A Sharma','V Kohli','R Gaikwad','S Iyer','H Pandya','R Jadeja','KL Rahul'];
const bowlers=['J Bumrah','M Siraj','A Singh','K Yadav'];
const buckets=['0-5','6-10','11+'];
const signToken=user=>jwt.sign({id:user._id,role:user.role,name:user.name},JWT_SECRET,{expiresIn:'7d'});
async function auth(req,res,next){try{const token=req.headers.authorization?.split(' ')[1];if(!token) return res.status(401).json({error:'Authentication required'});req.user=jwt.verify(token,JWT_SECRET);next();}catch{return res.status(401).json({error:'Invalid or expired token'});}}
const admin=(req,res,next)=>req.user?.role==='admin'?next():res.status(403).json({error:'Admin access required'});
const emit=(matchId,payload)=>{for(const ws of clients.get(matchId)||[]) if(ws.readyState===WebSocket.OPEN){if(ws.buffering) ws.buffer.push(payload); else ws.send(JSON.stringify(payload));}};
function calcScore(balls){const runs=balls.reduce((s,b)=>s+b.totalRuns,0),wickets=balls.filter(b=>b.isWicket).length,legal=balls.filter(b=>b.isLegal).length;return {runs,wickets,legalBalls:legal,overs:`${Math.floor(legal/6)}.${legal%6}`,runRate:legal?(runs/(legal/6)).toFixed(2):'0.00'};}
async function getStats(matchId){const balls=await Ball.find({matchId}).sort({seq:1}).lean();const score=calcScore(balls);const byBatter={};for(const b of balls)byBatter[b.batter]=(byBatter[b.batter]||0)+b.runs;const top=Object.entries(byBatter).sort((a,b)=>b[1]-a[1])[0];return {...score,topScorer:top?{name:top[0],runs:top[1]}:null};}
app.get('/api/health',(req,res)=>res.json({status:'ok'}));
app.post('/api/auth/signup',async(req,res)=>{try{const {email,password,name}=req.body||{};if(!email||!password||!name||password.length<8)return res.status(400).json({error:'Name, valid email and password (8+ characters) are required'});const normalized=email.toLowerCase().trim();if(await User.exists({email:normalized}))return res.status(409).json({error:'Email already registered'});const role=normalized===(process.env.ADMIN_EMAIL||'').toLowerCase()?'admin':'fan';const user=await User.create({name,email:normalized,passwordHash:await bcrypt.hash(password,12),role});res.status(201).json({token:signToken(user),user:{id:user._id,name:user.name,email:user.email,role:user.role}});}catch(e){res.status(500).json({error:'Could not create account'});}});
app.post('/api/auth/login',async(req,res)=>{const {email,password}=req.body||{};const user=await User.findOne({email:email?.toLowerCase().trim()});if(!user||!await bcrypt.compare(password||'',user.passwordHash))return res.status(401).json({error:'Invalid email or password'});res.json({token:signToken(user),user:{id:user._id,name:user.name,email:user.email,role:user.role}});});
app.get('/api/matches',async(req,res)=>res.json([{id:'demo',title:'India vs World XI',status:'LIVE',venue:'Krikbuzz Arena',...await getStats('demo')} ]));
app.get('/api/matches/:id/balls',async(req,res)=>{const since=Math.max(0,Number(req.query.since)||0);const balls=await Ball.find({matchId:req.params.id,seq:{$gt:since}}).sort({seq:1}).lean();res.json({balls});});
app.get('/api/matches/:id/score',async(req,res)=>res.json(await getStats(req.params.id)));
app.post('/api/matches/:id/predictions',auth,async(req,res)=>{const {innings,over,bucket}=req.body||{};if(![...buckets].includes(bucket))return res.status(400).json({error:'Invalid bucket'});const state=matchState[req.params.id];if(!state)return res.status(404).json({error:'Match not found'});if(innings!==state.innings||over!==state.over+1||state.ball!==0)return res.status(409).json({error:'Predictions are locked or this is not the next over'});try{const prediction=await Prediction.create({matchId:req.params.id,userId:req.user.id,innings,over,bucket});res.status(201).json({prediction});}catch(e){if(e.code===11000)return res.status(409).json({error:'You already predicted this over'});res.status(500).json({error:'Could not save prediction'});}});
app.get('/api/matches/:id/leaderboard',async(req,res)=>{const rows=await Prediction.aggregate([{$match:{matchId:req.params.id}},{$group:{_id:'$userId',points:{$sum:'$points'}}},{$sort:{points:-1}},{$limit:50},{$lookup:{from:'users',localField:'_id',foreignField:'_id',as:'user'}},{$unwind:'$user'},{$project:{name:'$user.name',points:1}}]);res.json({leaderboard:rows});});
const chatLimiter=rateLimit({windowMs:10000,limit:5,standardHeaders:true,legacyHeaders:false,message:{error:'Chat rate limit: maximum 5 messages per 10 seconds'}});
app.post('/api/matches/:id/chat',auth,chatLimiter,async(req,res)=>{const text=(req.body?.text||'').trim();if(!text||text.length>500)return res.status(400).json({error:'Message must be 1–500 characters'});if(!await moderate(text))return res.status(422).json({error:'Message blocked by chat moderation'});const msg=await Chat.create({matchId:req.params.id,userId:req.user.id,name:req.user.name,text});const out={type:'chat',chat:{id:msg._id,name:msg.name,text:msg.text,createdAt:msg.createdAt}};emit(req.params.id,out);res.status(201).json(out.chat);});
app.get('/api/matches/:id/chat',async(req,res)=>{const messages=await Chat.find({matchId:req.params.id}).sort({createdAt:-1}).limit(50).lean();res.json({messages:messages.reverse()});});
app.post('/api/matches/:id/ask',async(req,res)=>{const question=(req.body?.question||'').trim();if(!question)return res.status(400).json({error:'Question is required'});const stats=await getStats(req.params.id);res.json({answer:await answerQuestion(question,stats)});});
app.post('/api/matches/:id/simulate',auth,admin,async(req,res)=>{const ball=await createBall(req.params.id);res.json({ball});});
async function scorePreviousOver(matchId,innings,over){const balls=await Ball.find({matchId,innings,over}).lean();const total=balls.reduce((n,b)=>n+b.totalRuns,0);const actual=total<=5?'0-5':total<=10?'6-10':'11+';const idx=buckets.indexOf(actual);const predictions=await Prediction.find({matchId,innings,over,scored:false});for(const p of predictions){const diff=Math.abs(buckets.indexOf(p.bucket)-idx);p.points=diff===0?10:diff===1?3:0;p.scored=true;await p.save();}}
async function createBall(matchId='demo'){
  const state=matchState[matchId]|| (matchState[matchId]={seq:0,innings:1,over:0,ball:0,runs:0,wickets:0,overRuns:0});
  if(state.ball===0&&state.over>0) await scorePreviousOver(matchId,state.innings,state.over);
  const overNumber=state.over+1, ballNumber=state.ball+1;
  const isLegal=Math.random()>0.08;const isWicket=Math.random()<0.045;const runs=isWicket?0:[0,0,1,1,2,3,4,6][Math.floor(Math.random()*8)];const extras=isLegal?0:(Math.random()<0.5?1:0);const totalRuns=runs+extras;
  if(isLegal){state.ball++;if(state.ball===6){state.ball=0;state.over++;}}
  state.runs+=totalRuns;if(isWicket)state.wickets++;
  const ball=await Ball.create({matchId,seq:++state.seq,innings:state.innings,over:overNumber,ball:ballNumber,batter:players[Math.min(state.wickets,players.length-1)],bowler:bowlers[(overNumber-1)%bowlers.length],runs,extras,totalRuns,isWicket,isLegal});
  const payload=ball.toObject();emit(matchId,{type:'ball',ball:payload,seq:payload.seq});
  makeCommentary(payload).then(async commentary=>{await Ball.updateOne({_id:ball._id},{$set:{commentary}});emit(matchId,{type:'commentary',seq:payload.seq,commentary});}).catch(()=>{});
  return payload;
}
server.on('upgrade',(req,socket,head)=>{const url=new URL(req.url,'http://localhost');if(url.pathname!=='/ws'){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req,url));});
wss.on('connection',async(ws,req,url)=>{const matchId=url.searchParams.get('matchId')||'demo';const since=Math.max(0,Number(url.searchParams.get('since'))||0);if(!clients.has(matchId))clients.set(matchId,new Set());const set=clients.get(matchId);set.add(ws);ws.buffering=true;ws.buffer=[];
  try{const missed=await Ball.find({matchId,seq:{$gt:since}}).sort({seq:1}).lean();for(const ball of missed)if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ball',ball,seq:ball.seq}));ws.buffer.sort((a,b)=>(a.seq||0)-(b.seq||0));for(const event of ws.buffer)if(event.seq> (missed.at(-1)?.seq||since)&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(event));}catch{}
  ws.buffering=false;ws.buffer=[];ws.on('close',()=>set.delete(ws));
});
async function start(){await mongoose.connect(process.env.MONGO_URI||'mongodb://127.0.0.1:27017/krikbuzz_live');await Ball.init();await Prediction.init();const latest=await Ball.findOne({matchId:'demo'}).sort({seq:-1}).lean();if(latest){const all=await Ball.find({matchId:'demo'}).sort({seq:1}).lean();const state=matchState.demo;state.seq=latest.seq;for(const b of all){state.runs+=b.totalRuns;if(b.isWicket)state.wickets++;if(b.isLegal){state.ball++;if(state.ball===6){state.ball=0;state.over++;}}}}
  await server.listen(PORT);console.log(`Krikbuzz API listening on ${PORT}`);setInterval(()=>createBall('demo').catch(err=>console.error('Simulator:',err.message)),2000);
}
start().catch(err=>{console.error(err);process.exit(1);});
