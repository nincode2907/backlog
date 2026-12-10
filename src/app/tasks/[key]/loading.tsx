import { PageSkeleton } from '@/components/Skeleton';

export default function Loading() {
  return <PageSkeleton label="Task" rows={5} cards={3} />;
}
