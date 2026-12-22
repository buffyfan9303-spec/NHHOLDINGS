import type { NextConfig } from "next";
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
