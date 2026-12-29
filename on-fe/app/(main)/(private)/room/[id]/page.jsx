'use client';

import { use } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import useUserInfo from '@/hooks/user/useUserInfo';

const MetaverseContainer = dynamic(
    () => import('@/components/metaverse/MetaverseContainer'),
    { ssr: false }
);


export default function MetaversePage({ params }) {
    // Next.js 최신 버전에서 params를 Promise로 처리
    const resolvedParams = use(params);
    const roomId = resolvedParams.id;
    const { memberId, nickname, status, fetchUser } = useUserInfo();

    if (status === 'error') {
        return (
            <main className="grid h-screen place-content-center gap-6 text-center">
                <p role="alert">회원 정보를 불러오지 못했어요.</p>
                <button onClick={fetchUser}>다시 시도</button>
                <Link href="/room">방 목록으로</Link>
            </main>
        );
    }


    return (
        <div className="w-full h-screen">
            <MetaverseContainer userId={memberId} userNickname={nickname} roomId={roomId} />
        </div>
    );
}
