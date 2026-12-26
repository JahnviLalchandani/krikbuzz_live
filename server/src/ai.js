const API_KEY=process.env.LLM_API_KEY;
const BASE=(process.env.LLM_BASE_URL||'https://api.groq.com/openai/v1').replace(/\/$/,'');
const MODEL=process.env.LLM_MODEL||'llama-3.3-70b-versatile';

async function askModel(system,user,temperature=0.3){
  if(!API_KEY) return null;
  try{
    const response=await fetch(`${BASE}/chat/completions`,{method:'POST',headers:{'content-type':'application/json','authorization':`Bearer ${API_KEY}`},body:JSON.stringify({model:MODEL,temperature,messages:[{role:'system',content:system},{role:'user',content:user}]})});
    if(!response.ok) return null;
    const data=await response.json(); return data.choices?.[0]?.message?.content?.trim()||null;
  }catch{return null;}
}
export async function makeCommentary(ball){
  const fallback=`${ball.batter} scores ${ball.totalRuns} run${ball.totalRuns===1?'':'s'}${ball.isWicket?' — wicket!': ''}.`;
  const answer=await askModel('Write one short, energetic cricket commentary line using only the supplied delivery facts. Do not add facts, player history or assumptions. Return only the line.',JSON.stringify({batter:ball.batter,bowler:ball.bowler,runs:ball.runs,extras:ball.extras,totalRuns:ball.totalRuns,isWicket:ball.isWicket,over:ball.over,ball:ball.ball}),0.7);
  return answer||fallback;
}
export async function moderate(text){
  const localBad=/(\b(fuck|shit|bitch|cunt|motherfucker)\b)/i.test(text);
  if(localBad) return false;
  const result=await askModel('You moderate a cricket fan chat. Reply with exactly ALLOW or BLOCK. Block threats, targeted harassment, hate, sexual abuse and severe profanity. Allow ordinary sports banter.',text,0);
  return !result || /^ALLOW\b/i.test(result);
}
export async function answerQuestion(question,stats){
  const q=question.toLowerCase();
  if(/top scorer|most runs|highest run/.test(q)) return stats.topScorer?`${stats.topScorer.name} is the top scorer with ${stats.topScorer.runs} runs.`:'There are no batting records yet.';
  if(/total runs|team score|score now|how many runs/.test(q)) return `The current score is ${stats.runs}/${stats.wickets} in ${stats.overs} overs.`;
  if(/wicket|how many out/.test(q)) return `The team has lost ${stats.wickets} wicket${stats.wickets===1?'':'s'}.`;
  if(/run rate/.test(q)) return `The current run rate is ${stats.runRate}.`;
  const model=await askModel('Answer only from the JSON match data. If the data does not contain the answer, say: "I cannot answer that from the available match data." Never infer or invent statistics.',JSON.stringify({question,matchData:stats}),0.1);
  if(model && !/cannot answer/i.test(model)) return model;
  return 'I cannot answer that from the available match data.';
}
