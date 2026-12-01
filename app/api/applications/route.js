import { currentUser, handle } from "@/lib/api";
import { createApplication, listApplications } from "@/lib/applications";

export const dynamic = "force-dynamic";
const originOf = (req) => (process.env.APP_URL || new URL(req.url).origin).replace(/\/$/, "");

export const GET = handle(async () => listApplications());
export const POST = handle(async (req) => createApplication(await req.json(), await currentUser(), originOf(req)));
