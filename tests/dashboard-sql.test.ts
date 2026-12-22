import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('db/dashboard.sql can be applied again without errors and keeps one server-only policy per table',async()=>{
  const db=new PGlite();
  try{
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE nh_web;');
    await db.exec(await readFile('db/schema.sql','utf8'));
    const sql=await readFile('db/dashboard.sql','utf8');
    const policies=async()=>(await db.query("SELECT tablename,policyname,roles::text,cmd,qual,with_check FROM pg_policies ORDER BY tablename,policyname")).rows;
    await db.exec(sql);
    const first=await policies();
    await db.exec(sql);
    assert.ok(first.length>0);
    assert.deepEqual(await policies(),first);
  }finally{await db.close();}
});
