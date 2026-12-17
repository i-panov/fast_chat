// React Native modules read __DEV__ at import time; unit tests run in Node.
(globalThis as { __DEV__?: boolean }).__DEV__ = false;
