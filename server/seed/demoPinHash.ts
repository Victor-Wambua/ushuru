/**
 * PBKDF2-SHA256 hash (600,000 iterations, random salt) of the demo PIN, which is public: the sign-in page
 * prints it. It is precomputed so that opening the demo does not spend a few hundred milliseconds of
 * CPU deriving it on a phone. tests/seed.test.ts checks that it still matches `DEMO_PIN`.
 */
export const DEMO_PIN_HASH =
  'pbkdf2-sha256$600000$0f4dd9d3412defa9b6a5db7e0cada220$70d6c2484e4b93572c8ec23f309aa1fcea8ee24f2ffc565b7d559dcd15eaedd6';
