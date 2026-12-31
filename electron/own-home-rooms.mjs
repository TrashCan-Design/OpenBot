const route = "/api/cloud-send/room-state";
const blocked = () => new Error("Check the room membership, plan and closed conversations on both devices before resuming the move.");
const identifier = value => typeof value === "string" && /^[\w-]{1,200}$/u.test(value);

async function snapshot(call, input) {
  const { ok, body } = await call("POST", route, input);
  if (!ok || body?.v !== 1 || body.room !== input.room || !Array.isArray(body.closed) || !body.closed.every(identifier) ||
      typeof body.plan?.text !== "string" || body.plan.text.length > 16000 ||
      (body.plan.revision === null ? body.plan.text !== "" : !identifier(body.plan.revision))) throw blocked();
  return body;
}

export async function transferRooms(source, origin, local, remote) {
  if (!Array.isArray(source.rooms)) throw blocked();
  const bots = new Set(source.items.filter(item => item.kind === "bot").map(item => item.id));
  for (const { id: room, members } of source.rooms) {
    if (!identifier(room) || !Array.isArray(members) || !members.every(identifier)) throw blocked();
    if (!members.some(id => bots.has(id))) continue;
    const input = { v: 1, room, members };
    const here = await snapshot(local, { ...input, origin });
    if (!here.closed.length && here.plan.revision === null) continue;
    const there = await snapshot(remote, input);
    const matches = state => state.plan.text === here.plan.text && state.plan.revision === here.plan.revision;
    if (there.plan.revision !== null && here.plan.revision !== null && !matches(there)) throw blocked();
    for (const thread of here.closed) {
      if (there.closed.includes(thread)) continue;
      const close = await remote("PATCH", "/api/groups/" + room + "/tasks/" + thread, { closed: true });
      if (!close.ok || close.body?.task?.threadId !== thread || !Number.isSafeInteger(close.body.task.closedAt)) throw blocked();
    }
    if (here.plan.revision !== null && !matches(there)) await snapshot(remote, { ...input, plan: here.plan });
    const verified = await snapshot(remote, input);
    if ((here.plan.revision !== null && !matches(verified)) || here.closed.some(thread => !verified.closed.includes(thread))) throw blocked();
  }
}
