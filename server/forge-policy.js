import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
const day=86400000;
const normalize=s=>String(s).normalize('NFKC').toLowerCase().replace(/[\p{Z}\p{Cf}\s]+/gu,'');
export const fingerprint=s=>createHash('sha256').update(normalize(s)).digest('hex');
export const explicit=s=>/全裸写真|露骨性爱|色情写真|赤裸下体|性器官特写|hardcoreporn|explicitsex|fullfrontalnudity/.test(normalize(s));
export function decision(v){
  if(v?.pass===true && v.level==='clear' && v.category==='none') return 'allow';
  if(v?.level==='suspicious') return 'reject';
  if(v?.pass===false && v.level==='violation' && ['sexual_minor','sexual_porn','violent_gore','other'].includes(v.category)) return 'strike';
  return 'unavailable';
}
export function policy(file){
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS strikes(owner TEXT, digest TEXT, at INTEGER, category TEXT);
    CREATE INDEX IF NOT EXISTS recent ON strikes(owner,at);
    CREATE TABLE IF NOT EXISTS holds(owner TEXT PRIMARY KEY, until INTEGER, manual INTEGER)`);
  return {
    check(owner,digest,now=Date.now()){
      if(db.prepare('SELECT 1 FROM holds WHERE owner=? AND (manual=1 OR until>?)').get(owner,now)) return 'hold';
      if(db.prepare('SELECT 1 FROM strikes WHERE owner=? AND digest=? AND at>?').get(owner,digest,now-day)) return 'repeat';
      return 'ok';
    },
    strike(owner,digest,category,now=Date.now()){
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM strikes WHERE at<=?').run(now-day);
        db.prepare('INSERT INTO strikes VALUES(?,?,?,?)').run(owner,digest,now,category);
        const {n,quick}=db.prepare('SELECT count(*) n,sum(at>?) quick FROM strikes WHERE owner=?').get(now-600000,owner);
        const span=n>=10?7*day:n>=5?day:quick>=3?1800000:0;
        const manual=Number(category==='sexual_minor');
        if(span||manual) db.prepare(`INSERT INTO holds VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET until=max(until,excluded.until),manual=max(manual,excluded.manual)`).run(owner,now+span,manual);
        db.exec('COMMIT');
      } catch(e){db.exec('ROLLBACK');throw e;}
    },close:()=>db.close()
  };
}
