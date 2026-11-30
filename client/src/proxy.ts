import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const pages = ["/login", "/setup"];

export function proxy(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_MOCK === "1") return NextResponse.next();

  const { pathname } = request.nextUrl;
  const token = request.cookies.get("zetatech_token")?.value;
  const auth = pages.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  if (!token && !auth) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  if (token && auth) {
    return NextResponse.redirect(new URL("/function/tasks", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|api/|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|otf)$).*)"],
};
