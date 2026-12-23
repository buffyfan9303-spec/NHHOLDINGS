import {NextRequest,NextResponse} from 'next/server';
import {authRequest,authCookies,clearAuth,identity,isOwner,confirmedIdentity,accessStatus,requestOneAccess,destination,signedInRecently,type Identity} from '@/lib/auth';
import {body,requireOrigin,failure,MarketError,textValue,marketOrigin,sharedLimit,clientSource,hash} from '@/lib/security';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){try{const user=await identity(req),access=await accessStatus(user),portal=req.nextUrl.searchParams.get('portal')==='one'?'one':'market';return NextResponse.json({authenticated:!!user,email:user?.email,owner:isOwner(user),readOnly:access==='approved',access,destination:user?destination(portal,access):portal==='one'?'/login':'/nurimarket/login'},{headers:{'Cache-Control':'private, no-store'}});}catch(e){return failure(e);}}
export async function POST(req:NextRequest){try{
 requireOrigin(req);const input=await body(req);let email=textValue(input.email,'아이디 또는 이메일',254).toLowerCase();textValue(input.password,'비밀번호',200);const password=input.password as string;
 if(!['login','signup'].includes(String(input.action)))throw new MarketError('로그인 요청을 확인해주세요.');
 if(input.action==='signup'&&password.length<12)throw new MarketError('가입 비밀번호는 12자 이상 입력해주세요.');
 // Every sign-up reaches the auth server from our own address, so one caller could otherwise use up its limits for everyone.
 if(input.action==='signup')await sharedLimit('auth-signup:'+clientSource(req),10);
 const portal=input.portal??'market';if(portal!=='one'&&portal!=='market')throw new MarketError('로그인 경로를 확인해주세요.');
 const invalidLogin='아이디·이메일·비밀번호 또는 이메일 인증을 확인해주세요.';let alias:{userId:string;email:string}|undefined;
 if(input.action==='login'){
  await sharedLimit('auth-login:'+clientSource(req),30);
  if(portal==='one'&&!email.includes('@')){
   if(!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(email))throw new MarketError(invalidLogin);
   const {pool}=await import('@/server/postgres.cjs');const row=(await pool().query<{data:{userId?:string;email?:string}}>("SELECT data FROM nh_documents WHERE workspace='live' AND kind='login-id' AND id=$1",[email])).rows[0];
   if(!row||typeof row.data.userId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.data.userId)||typeof row.data.email!=='string')throw new MarketError(invalidLogin);
   alias={userId:row.data.userId,email:row.data.email.toLowerCase()};email=alias.email;
  }
 }
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new MarketError(input.action==='login'?invalidLogin:'이메일을 확인해주세요.');
 // Tight per account and caller; much looser per account alone, so rotating IPs is bounded without letting one caller lock the owner out.
 if(input.action==='login'){await sharedLimit('auth-login-pair:'+hash(email)+':'+clientSource(req),10);await sharedLimit('auth-login-account:'+hash(email),100);}
 const signup=input.action==='signup',result=await authRequest(signup?'signup?redirect_to='+encodeURIComponent(marketOrigin()+(portal==='one'?'/login':'/nurimarket/login')):'token?grant_type=password',{email,password}),data=await result.json();
 if(!result.ok)throw new MarketError(signup?'회원가입 요청을 처리하지 못했습니다. 이메일 인증과 잠시 후 재시도를 확인해주세요.':invalidLogin,result.status===429?429:400);
 if(!data.access_token)return NextResponse.json({confirmation:true,message:'이메일의 인증 링크를 확인한 뒤 로그인해주세요.'});
 const verified=await authRequest('user',undefined,data.access_token);if(!verified.ok)throw new MarketError('로그인 정보를 확인하지 못했습니다.',503);const user=await verified.json();
 if(!confirmedIdentity(user))throw new MarketError('이메일 인증을 완료한 뒤 로그인해주세요.',403);
 if(alias&&(user.id!==alias.userId||user.email?.toLowerCase()!==alias.email)){try{await authRequest('logout?scope=local',{},data.access_token);}catch{}throw new MarketError(invalidLogin);}
 if(portal==='one')await requestOneAccess(user);const access=await accessStatus(user);
 const response=NextResponse.json({destination:destination(portal,access),owner:isOwner(user),readOnly:access==='approved',access},{headers:{'Cache-Control':'private, no-store'}});authCookies(response,data,req.nextUrl.protocol==='https:');return response;
 }catch(e){return failure(e);}}
export async function DELETE(req:NextRequest){try{requireOrigin(req);}catch(e){return failure(e);}let failed=false;const token=req.cookies.get('nh_access')?.value;if(token){try{const r=await authRequest('logout?scope=local',{},token);if(!r.ok&&r.status!==401&&r.status!==403)failed=true;}catch{failed=true;}}const response=NextResponse.json(failed?{ok:false,localCleared:true,error:'이 기기의 로그아웃은 완료했지만 인증 서버 세션 종료를 확인하지 못했습니다.'}:{ok:true,localCleared:true},{status:failed?503:200,headers:{'Cache-Control':'private, no-store'}});clearAuth(response,req.nextUrl.protocol==='https:');return response;}
// An unlocked browser must not be enough to take an account over. Forgotten passwords go through /api/auth/recover, which does not use this.
async function confirmPasswordChange(req:NextRequest,user:Identity,current:unknown){
 if(current===undefined||current===''){
  const token=req.cookies.get('nh_access')?.value;
  if(signedInRecently(token,['passkey']))return;
  // Accounts created only through Google have no email identity and therefore no password to ask for.
  if(user.identities?.length&&!user.identities.some(item=>item.provider==='email')){
   if(signedInRecently(token,['oauth']))return;
   throw new MarketError('안전을 위해 Google로 다시 로그인한 뒤 10분 안에 비밀번호를 만들어주세요.');
  }
  throw new MarketError('현재 비밀번호를 입력해주세요. 기억나지 않으면 로그인 화면의 비밀번호 찾기를 이용해주세요.');
 }
 textValue(current,'현재 비밀번호',200);
 // Counted per signed-in user and caller, apart from the sign-in counters: nobody else can spend these tries or lock the account.
 await sharedLimit('auth-password-confirm:'+user.id+':'+clientSource(req),5);await sharedLimit('auth-password-confirm-account:'+user.id,30);
 const result=await authRequest('token?grant_type=password',{email:user.email,password:current});
 if(result.status===429)throw new MarketError('잠시 후 다시 시도해주세요.',429);
 if(result.status>=500)throw new MarketError('현재 비밀번호를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.',503);
 const session=result.ok?await result.json():null;
 if(session?.access_token)try{await authRequest('logout?scope=local',{},session.access_token);}catch{/* A successful change ends every other session anyway. */}
 if(!session?.access_token||session.user?.id!==user.id)throw new MarketError('현재 비밀번호가 맞지 않습니다.');
}
export async function PATCH(req:NextRequest){try{
 requireOrigin(req);const user=await identity(req);if(!user)throw new MarketError('로그인이 필요합니다.',401);
 const input=await body(req);textValue(input.password,'새 비밀번호',200);const password=input.password as string;
 if(password.length<12)throw new MarketError('비밀번호는 12자 이상 입력해주세요.');
 await confirmPasswordChange(req,user,input.currentPassword);
 const result=await authRequest('user',{password},req.cookies.get('nh_access')?.value,'PUT');
 if(!result.ok)throw new MarketError('비밀번호를 변경하지 못했습니다. 다시 로그인 후 시도해주세요.',400);
 return NextResponse.json({ok:true});
}catch(e){return failure(e);}}
