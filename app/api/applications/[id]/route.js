import { currentUser, handle } from "@/lib/api";
import { applicationAction, getApplication } from "@/lib/applications";

export const dynamic = "force-dynamic";
const originOf = (req) => (process.env.APP_URL || new URL(req.url).origin).replace(/\/$/, "");

export const GET = handle(async (req, { params }) => getApplication((await params).id));
export const POST = handle(async (req, { params }) => applicationAction((await params).id, await req.json(), await currentUser(), originOf(req)));
