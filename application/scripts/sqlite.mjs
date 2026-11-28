import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
export function database(filename){
  const db=new DatabaseSync(filename);
  if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='marks'").get()){
    db.exec(fs.readFileSync(new URL("../drizzle/0000_studio.sql",import.meta.url),"utf8"));
  }
  if(!db.prepare("SELECT name FROM sqlite_master WHERE name='calendar_items'").get())db.exec(fs.readFileSync(new URL("../drizzle/0001_calendar.sql",import.meta.url),"utf8"));
  db.exec(fs.readFileSync(new URL("../drizzle/0002_retire_calendar_links.sql",import.meta.url),"utf8"));
  return {
    prepare(sql){
      const statement=db.prepare(sql);let params=[];
      return {bind(...values){params=values;return this},first(){return statement.get(...params)},all(){return {results:statement.all(...params)}},run(){return {meta:{changes:statement.run(...params).changes}}}};
    },
    batch(statements){db.exec("BEGIN");try{const values=statements.map(s=>s.run());db.exec("COMMIT");return values}catch(e){db.exec("ROLLBACK");throw e}},
    close(){db.close()}
  };
}

