'use client';

import Link from 'next/link';
import Image from 'next/image';
import DefaultPageFrame from '@/components/DefaultPageFrame';
import ROUTES from '@/constants/ROUTES';
import { useUserStore } from '@/stores/userStore';
import { pressStart2P } from '@/constants/FONT';
import Plaza from '../plaza/Plaza';

export default function Main() {
    const member = useUserStore(state => state.loginStatus);
    const authStatus = useUserStore(state => state.authStatus);
    if (authStatus !== 'ready' && !member) return null;

    if (member) {
        return (
            <div className="h-dvh overflow-auto">
                <DefaultPageFrame>
                    <main className="relative flex min-h-[calc(100dvh-10rem)] flex-col items-center justify-center gap-8 pb-12 text-center text-white">
                        <Image src="/assets/on_icon.svg" width={300} height={300} alt="" className="w-[min(25dvh,30rem)]" />
                        <h1 className={pressStart2P.className}>ON</h1>
                        <p>각자의 할 일, 함께하는 시간.</p>
                        <Link href={ROUTES.ROOM} className="rounded-xl bg-[#ffdc61] px-8 py-4 font-bold text-[#183f35]">
                            회원으로 시작하기
                        </Link>
                        <Link href="/plaza" className="underline">게스트로 광장 둘러보기</Link>
                    </main>
                </DefaultPageFrame>
            </div>
        );
    }

    return <Plaza />;
}
