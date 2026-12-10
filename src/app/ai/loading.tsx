import { PageSkeleton } from '@/components/Skeleton';

export default function Loading() {
  return <PageSkeleton label="AI" stats={3} rows={8} />;
}
