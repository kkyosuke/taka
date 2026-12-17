import { report } from "@/lib/operations";
import { getAuth } from "@/lib/auth";
export const runtime = "nodejs";
export async function GET(request: Request) {
  return report("auth", await getAuth().handler(request));
}
export const POST = GET;
