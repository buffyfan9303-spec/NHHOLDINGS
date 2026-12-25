'use strict';

const {randomUUID} = require('node:crypto');
const {pool} = require('./postgres.cjs');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const scope = "workspace='live' AND kind='personal-item'";
const owned = scope + " AND id=$1 AND data->>'ownerId'=$2";

function personalWorkspace(ownerId) {
  if (typeof ownerId !== 'string' || !uuidPattern.test(ownerId)) throw new Error('Invalid workspace identity');
  const query = (sql, params) => pool().query(sql, params);
  const key = id => [ownerId + ':' + id, ownerId];
  const item = ({id, data}) => ({
    id: id.slice(ownerId.length + 1),
    kind: data.kind,
    title: data.title,
    detail: data.detail,
    dueOn: data.dueOn,
    dueTime: data.dueTime,
    done: data.done,
    ...(data.completedAt ? {completedAt:data.completedAt} : {}),
    ...(data.projectId ? {projectId:data.projectId} : {}),
    ...(data.focusOn && data.focusTime ? {focusOn:data.focusOn,focusTime:data.focusTime} : {}),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    version: data.version,
  });

  async function list() {
    const rows = await query(
      "SELECT id,data FROM nh_documents WHERE " + scope + " AND id LIKE $1 AND data->>'ownerId'=$2 ORDER BY updated DESC,id",
      [ownerId + ':%', ownerId],
    );
    return rows.rows.map(item);
  }

  async function get(id) {
    const row = (await query('SELECT id,data FROM nh_documents WHERE ' + owned, key(id))).rows[0];
    return row ? item(row) : null;
  }

  async function create(draft, id = randomUUID()) {
    const now = new Date().toISOString();
    const data = {...draft, ...(draft.done ? {completedAt:now} : {}), ownerId, createdAt: now, updatedAt: now, version: 1};
    const row = (await query(
      "INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-item',$1,$2) ON CONFLICT DO NOTHING RETURNING id,data",
      [key(id)[0], JSON.stringify(data)],
    )).rows[0];
    if (row) return item(row);
    const saved = await get(id);
    if (saved && saved.version === 1 && Object.keys(draft).every(field => saved[field] === draft[field])) return saved;
    return null;
  }

  async function update(previous, draft) {
    const now=new Date().toISOString();
    const data = {
      ...draft,
      ...(draft.done ? {completedAt:previous.done ? previous.completedAt??previous.updatedAt : now} : {}),
      ...(previous.focusOn&&previous.focusTime ? {focusOn:previous.focusOn,focusTime:previous.focusTime} : {}),
      ownerId,
      createdAt: previous.createdAt,
      updatedAt: now,
      version: previous.version + 1,
    };
    const row = (await query(
      "UPDATE nh_documents SET data=$3,updated=clock_timestamp() WHERE " + owned + " AND data->>'version'=$4 RETURNING id,data",
      [...key(previous.id), JSON.stringify(data), String(previous.version)],
    )).rows[0];
    return row ? item(row) : null;
  }

  async function remove(id, version) {
    return (await query(
      "DELETE FROM nh_documents WHERE " + owned + " AND data->>'version'=$3 RETURNING id",
      [...key(id), String(version)],
    )).rows.length === 1;
  }

  // 방금 지운 기록을 같은 ID로 되살린다. 이미 있으면 덮어쓰지 않고, 응답을 못 받아 다시 보낸 같은 요청만 성공으로 본다.
  async function restore(id, {version, ...fields}) {
    const data = {...fields, ownerId, version: version + 1};
    const row = (await query(
      "INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-item',$1,$2) ON CONFLICT DO NOTHING RETURNING id,data",
      [key(id)[0], JSON.stringify(data)],
    )).rows[0];
    if (row) return item(row);
    const saved = await get(id);
    return saved && Object.keys(data).every(field => field === 'ownerId' || saved[field] === data[field]) ? saved : null;
  }

  return {list, get, create, update, remove, restore};
}

module.exports = {personalWorkspace, uuidPattern};
