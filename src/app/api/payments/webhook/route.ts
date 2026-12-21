import {NextRequest,NextResponse} from 'next/server';
import {getDB} from '@/lib/db';
import {paymentWebhook} from '@/lib/payments';
import {blocked,body,clientSource,failure,limit,MarketError} from '@/lib/security';
// Only failed secret checks count, so genuine provider notifications are never throttled by other callers.
export async function POST(req:NextRequest){const key='payment.webhook:'+clientSource(req);try{if(blocked(key,30))throw new MarketError('잠시 후 다시 시도해주세요.',429);return NextResponse.json(await paymentWebhook(await getDB(),await body(req)));}catch(error){if(error instanceof MarketError&&error.status===403&&!blocked(key,30))limit(key,30);return failure(error,req);}}
