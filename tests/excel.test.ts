import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ExcelJS from 'exceljs';
import {parseInvoices,workbookBuffer} from '../src/lib/excel';

const headers=['주문번호','택배사','송장번호'],rows=[['NM-1','CJ대한통운','000123456789'],['NM-2','우체국택배','6100000000001']];

test('exceljs writes and reads our workbooks in memory, on disk and as a stream',async()=>{
  const bytes=await workbookBuffer(headers,rows);
  assert.deepEqual(await parseInvoices(bytes),rows.map(([orderNumber,carrier,trackingNumber])=>({orderNumber,carrier,trackingNumber})));
  const folder=await mkdtemp(join(tmpdir(),'nuri-excel-')),file=join(folder,'a.xlsx');
  try{
    const book=new ExcelJS.Workbook();await book.xlsx.load(bytes as never);
    assert.equal(book.worksheets[0].getRow(1).font?.bold,true);assert.equal(book.worksheets[0].views[0].state,'frozen');
    await book.xlsx.writeFile(file);
    // The streaming reader is the only exceljs path that goes through unzipper. We do not use it, but the overridden version must not break it.
    const streamed:unknown[][]=[];
    for await(const sheet of new ExcelJS.stream.xlsx.WorkbookReader(file,{sharedStrings:'cache',worksheets:'emit'}))for await(const row of sheet)streamed.push((row.values as unknown[]).slice(1));
    assert.deepEqual(streamed,[headers,...rows]);
  }finally{await rm(folder,{recursive:true});}
});
