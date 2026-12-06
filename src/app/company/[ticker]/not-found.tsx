import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-lg font-semibold">Company not found</h1>
      <p className="mt-1 text-sm text-muted">We couldn&apos;t match that ticker to an SEC registrant.</p>
      <Link href="/" className="mt-4 inline-block text-sm text-accent hover:underline">
        Back to search
      </Link>
    </div>
  );
}
