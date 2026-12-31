import InviteEntry from './InviteEntry';

// 메신저·크롤러 미리보기에서 서버 조회·세션 생성·방 정보 노출을 일으키지 않는다.
export const metadata = {
    title: '친구 방 초대 · ON',
    description: '친구와 함께 공부하는 ON 아지트 초대 링크예요.',
    robots: { index: false, follow: false }
};

export default function InvitePage() {
    return <InviteEntry />;
}
