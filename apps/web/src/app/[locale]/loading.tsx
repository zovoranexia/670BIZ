import { BrandLoader } from '@/components/brand/brand-loader';

/** Route-transition fallback: the signature logo animation, centred. */
export default function Loading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <BrandLoader size={88} showLabel />
    </div>
  );
}
