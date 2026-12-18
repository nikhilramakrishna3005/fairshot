import http from 'k6/http'; import {Counter} from 'k6/metrics';
const c=new Counter('by'); const t0=Date.now();
export const options={scenarios:{a:{executor:'constant-arrival-rate',rate:700,timeUnit:'1s',duration:'75s',preAllocatedVUs:300,maxVUs:600}},thresholds:Object.fromEntries([0,1,2,3,4,5,6,7].flatMap(b=>['200','502'].map(s=>[`by{b:${b}0s,s:${s}}`,['count>=0']])))};
export default function(){const r=http.get(__ENV.URL);c.add(1,{b:`${Math.floor((Date.now()-t0)/10000)}0s`,s:String(r.status)});}
