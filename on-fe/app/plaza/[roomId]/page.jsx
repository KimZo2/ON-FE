import Plaza from '../Plaza';

export const metadata = { title: '열린 자습실 · ON' };

export default async function PublicRoomPage({ params }) {
    const { roomId } = await params;
    return <Plaza key={roomId} roomId={roomId} />;
}
