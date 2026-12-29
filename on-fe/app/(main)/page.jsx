'use client';

import Link from 'next/link';
import Image from 'next/image';
import DefaultPageFrame from '@/components/DefaultPageFrame';
import ROUTES from '@/constants/ROUTES';
import { useUserStore } from '@/stores/userStore';
import { pressStart2P } from '@/constants/FONT';
import styles from '../plaza/plaza.module.css';

export default function Main() {
    const member = useUserStore(state => state.loginStatus);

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

    return (
        <main lang="ko" className={styles.screen}>
            <div className={styles.school} />
            <header className={styles.header}>
                <h1><span className={styles.brand}>ON</span>아지트</h1>
                <Link href={ROUTES.LOGIN} className={styles.login}>회원 로그인</Link>
            </header>
            <section className={styles.welcome}>
                <Image src="/plaza/stand-yellow.webp" width={108} height={120} alt="" unoptimized />
                <h2>각자의 할 일, 함께하는 시간.</h2>
                <Link href="/plaza" className={styles.primary}>
                    로그인 없이 시작하기 <span aria-hidden="true">→</span>
                </Link>
            </section>
        </main>
    );
}
