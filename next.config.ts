import type { NextConfig } from "next";
// Pages stay static, so there is no nonce: Next's own inline bootstrap needs 'unsafe-inline'. Development needs eval for React.
const inline = `'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`;
const baseline = "object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
// Sign-in screens load nothing from other sites and link out only with full page loads, so the whole policy is enforced.
const signInPolicy = `default-src 'self'; script-src ${inline}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; ${baseline}`;
// Store pages switch without reloading, so every one of them can reach the Toss payment widget and the Kakao address search.
// Neither can be exercised here with a live contract: this part only reports to the browser console and blocks nothing.
const storePolicy = [
  "default-src 'self'", `script-src ${inline} https://*.tosspayments.com https://t1.daumcdn.net https://t1.kakaocdn.net`,
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "media-src 'self' blob:", "font-src 'self' data: https://*.tosspayments.com",
  "connect-src 'self' https://*.tosspayments.com", "frame-src https://*.tosspayments.com https://postcode.map.daum.net https://postcode.map.kakao.com",
  "form-action 'self' https://*.tosspayments.com",
].join("; ");
// Without passkeys /login/passkey is the shared 404 page, which can move on to the store without a reload.
const signInPages = ["/login", "/reset-password", "/access-pending", "/nurimarket/login", ...(process.env.NEXT_PUBLIC_ONE_PASSKEYS_ENABLED === "true" ? ["/login/passkey"] : [])];
const config: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg", "exceljs"],
  poweredByHeader: false,
  outputFileTracingIncludes: {'/*':['./db/supabase-ca.crt','./src/server/dashboard.html','./src/server/personal.html'],'/api/personal/ai/{cards,card-media}/*':['./src/server/fonts/Pretendard-Regular.woff2','./src/server/fonts/Pretendard-OFL.txt']},
  async redirects() {
    // 정확히 /one만 대시보드로 보낸다. /one/*는 public/one 정적 자산이라 건드리지 않는다.
    return [{ source: "/one", destination: "/dashboard", permanent: true }];
  },
  async headers() {
    return [{ source: "/:path*", headers: [
      {key:"X-Content-Type-Options",value:"nosniff"},
      {key:"Referrer-Policy",value:"strict-origin-when-cross-origin"},
      {key:"X-Frame-Options",value:"DENY"},
      {key:"Permissions-Policy",value:"camera=(), microphone=(), geolocation=()"}
    ]}, {
      // These routes send their own stricter policy; a second header from here would be added to it.
      source: "/((?!dashboard$|personal$|try/|api/one/connect/).*)",
      headers: [{key:"Content-Security-Policy",value:baseline}]
    }, {
      source: `/((?!dashboard$|personal$|try/|api/|one/|_next/|${signInPages.map(page => page.slice(1) + "$").join("|")}).*)`,
      headers: [{key:"Content-Security-Policy-Report-Only",value:storePolicy}]
    }, ...signInPages.map(source => ({
      source,
      headers: [{key:"Content-Security-Policy",value:signInPolicy}]
    })), {
      source: "/dashboard",
      headers: [{key:"Permissions-Policy",value:"camera=(), microphone=(self), geolocation=()"}]
    }, {
      // 원클릭 만들기 시범 링크: 토큰이 든 주소가 다른 사이트로 새지 않게 리퍼러를 보내지 않는다(전역 값보다 뒤에 둬야 덮어쓴다).
      source: "/try/:token",
      headers: [{key:"Referrer-Policy",value:"no-referrer"}]
    }, {
      // 글꼴 조각은 내용이 바뀌지 않는다. 글꼴을 교체할 때는 파일 경로(폴더 이름)를 바꿔야 한다.
      // CSS·JS는 주소에 버전이 없으므로 매번 재검증하는 기본값을 유지한다.
      source: "/one/fonts/:file(.+\\.woff2)",
      headers: [{key:"Cache-Control",value:"public, max-age=31536000, immutable"}]
    }, {
      source: "/one/operator-sw.js",
      headers: [
        {key:"Service-Worker-Allowed",value:"/dashboard"},
        {key:"Cache-Control",value:"no-cache"}
      ]
    }];
  }
};
export default config;
