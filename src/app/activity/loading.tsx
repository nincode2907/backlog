import { PageSkeleton } from '@/components/Skeleton';

export default function Loading() {
  return <PageSkeleton label="Hoạt động" stats={0} rows={12} />;
}
