import * as sqlite from 'node:sqlite'
import {applyPage,blank} from '../web/ledger.js'
import {WatchError} from './chain.js'

const Database = sqlite.Database ?? sqlite.DatabaseSync

export class Archive {
  constructor(path) {
    this.db=new Database(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS wallets (
        address TEXT PRIMARY KEY, label TEXT NOT NULL, checkpoint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transfers (
        address TEXT NOT NULL REFERENCES wallets(address) ON DELETE CASCADE,
        hash TEXT NOT NULL, height INTEGER, position INTEGER, payload TEXT NOT NULL,
        PRIMARY KEY(address,hash)
      );
      CREATE INDEX IF NOT EXISTS timeline ON transfers(address,height DESC,position DESC);
      CREATE TABLE IF NOT EXISTS submissions (
        address TEXT NOT NULL REFERENCES wallets(address) ON DELETE CASCADE,
        hash TEXT NOT NULL, PRIMARY KEY(address,hash)
      );
    `)
    this.put=this.db.prepare(`
      INSERT INTO transfers(address,hash,height,position,payload) VALUES (?,?,?,?,?)
      ON CONFLICT(address,hash) DO UPDATE SET height=excluded.height,position=excluded.position,
        payload=excluded.payload WHERE excluded.height IS NOT NULL OR transfers.height IS NULL`)
  }
  list() {
    return this.db.prepare('SELECT address,label FROM wallets ORDER BY rowid').all()
  }
  add(address,label) {
    if(typeof address!=='string'||!/^0x[a-f0-9]{40}$/.test(address) ||
      typeof label!=='string'||label.length>32) throw new WatchError('Invalid address or wallet name.',400)
    if(!this.has(address) && this.list().length>=8) throw new WatchError('The watchlist holds up to eight wallets.',409)
    const {transactions,...checkpoint}=blank(address)
    this.db.prepare(`INSERT INTO wallets(address,label,checkpoint) VALUES (?,?,?)
      ON CONFLICT(address) DO UPDATE SET label=excluded.label`).run(address,label.trim(),JSON.stringify(checkpoint))
  }
  has(address) {
    return !!this.db.prepare('SELECT 1 FROM wallets WHERE address=?').get(address)
  }
  forget(address) {
    this.db.prepare('DELETE FROM wallets WHERE address=?').run(address)
  }
  checkpoint(address) {
    const row=this.db.prepare('SELECT checkpoint FROM wallets WHERE address=?').get(address)
    if(!row) throw new WatchError('This address is no longer monitored.',404)
    return {...JSON.parse(row.checkpoint),transactions:[]}
  }
  snapshot(address) {
    const current=this.checkpoint(address)
    const total=this.db.prepare('SELECT count(*) AS n FROM transfers WHERE address=?').get(address).n
    current.transactions=this.db.prepare(`SELECT payload FROM transfers WHERE address=?
      ORDER BY height IS NULL DESC,height DESC,position DESC LIMIT 500`).all(address).map(r=>JSON.parse(r.payload))
    return {...current,total,trimmed:total>500,awaiting:this.waiting(address)}
  }
  waiting(address) {
    return this.db.prepare(`SELECT s.hash FROM submissions s LEFT JOIN transfers t
      ON s.address=t.address AND s.hash=t.hash WHERE s.address=? AND t.hash IS NULL
      ORDER BY s.rowid`).all(address).map(row=>row.hash)
  }
  register(address,hash) {
    if(this.db.prepare('SELECT 1 FROM submissions WHERE address=? AND hash=?').get(address,hash)) return
    const row=this.db.prepare('SELECT height FROM transfers WHERE address=? AND hash=?').get(address,hash)
    if(row?.height!=null && row.height<=this.checkpoint(address).finalized) return
    if(!row && this.waiting(address).length+this.pending(address).length>=3)
      throw new WatchError('Three pending hashes are already tracked. Save this hash to look up later.',409)
    this.db.prepare('INSERT INTO submissions(address,hash) VALUES (?,?)').run(address,hash)
  }
  pending(address) {
    return this.db.prepare('SELECT hash FROM transfers WHERE address=? AND height IS NULL').all(address).map(x=>x.hash)
  }
  untrack(address,hash) {
    this.db.prepare(`DELETE FROM submissions WHERE address=? AND hash=? AND NOT EXISTS
      (SELECT 1 FROM transfers WHERE address=? AND hash=? AND height IS NOT NULL)`).run(address,hash,address,hash)
    this.db.prepare('DELETE FROM transfers WHERE address=? AND hash=? AND height IS NULL').run(address,hash)
  }
  store(address,tx) {
    this.put.run(address,tx.hash,tx.block,tx.index??null,JSON.stringify(tx))
  }
  commit(address,page,older=false,discard=[]) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const previous=this.checkpoint(address)
      const {transactions,...next}=applyPage(previous,page,older)
      if(page.rewind) {
        const orphan=previous.trail.at(-1).number
        this.db.prepare('DELETE FROM transfers WHERE address=? AND height>=?').run(address,orphan)
      } else {
        for(const hash of discard) this.untrack(address,hash)
        for(const tx of page.transactions) this.store(address,tx)
        this.db.prepare(`DELETE FROM submissions WHERE address=? AND EXISTS
          (SELECT 1 FROM transfers t WHERE t.address=submissions.address AND t.hash=submissions.hash
            AND t.height<=?)`).run(address,next.finalized)
      }
      next.trimmed=false
      this.db.prepare('UPDATE wallets SET checkpoint=? WHERE address=?').run(JSON.stringify(next),address)
      this.db.exec('COMMIT')
      return next
    } catch(error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  history(address,after=null) {
    if(after!==null && (!Number.isSafeInteger(after?.block) || after.block<0 ||
        !Number.isSafeInteger(after?.index) || after.index<0)) throw new WatchError('Invalid archive cursor.',400)
    const result=this.db.prepare(`SELECT payload FROM transfers WHERE address=? AND height IS NOT NULL
      AND (height,position)<(?,?) ORDER BY height DESC,position DESC LIMIT 101`)
      .all(address,after?.block??Number.MAX_SAFE_INTEGER,after?.index??Number.MAX_SAFE_INTEGER)
    const transactions=result.slice(0,100).map(r=>JSON.parse(r.payload))
    const last=transactions.at(-1)
    return {transactions,after:result.length>100?{block:last.block,index:last.index}:null}
  }
  close() {this.db.close()}
}
