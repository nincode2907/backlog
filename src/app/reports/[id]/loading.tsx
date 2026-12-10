import { PageSkeleton } from '@/components/Skeleton';

export default function Loading() {
  return <PageSkeleton label="Báo cáo" stats={0} rows={10} />;
}
