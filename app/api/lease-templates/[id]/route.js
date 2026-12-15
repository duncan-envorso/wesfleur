import { handle } from "@/lib/api";
import { deleteTemplate, getTemplate, prefill, setTemplateArchived, updateTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = handle(async (req, { params }) => {
  const id = (await params).id;
  const u = new URL(req.url).searchParams;
  if (u.get("tenant")) return prefill(id, u.get("tenant"), u.get("lease"));
  return getTemplate(id);
});
export const PUT = handle(async (req, { params }) => updateTemplate((await params).id, await req.json()));
// { archived: true|false } archives or restores without re-saving the boxes.
export const PATCH = handle(async (req, { params }) => {
  const body = await req.json();
  if (body.archived === undefined) throw new Error("Nothing to change");
  return setTemplateArchived((await params).id, body.archived);
});
export const DELETE = handle(async (req, { params }) => deleteTemplate((await params).id));
