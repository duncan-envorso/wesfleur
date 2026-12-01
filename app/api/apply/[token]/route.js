import { handle } from "@/lib/api";
import { publicApplication, submitApplication } from "@/lib/applications";
import { clientMeta } from "@/lib/signing";

export const dynamic = "force-dynamic";

export const GET = handle(async (req, { params }) => publicApplication((await params).token));
export const POST = handle(async (req, { params }) => submitApplication((await params).token, await req.json(), clientMeta(req)));
