// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import "@testing-library/jest-dom";
import { TextEncoder } from "util";

// The Jest DOM environment lacks the encoder used during router startup.
if (!globalThis.TextEncoder) Object.assign(globalThis, { TextEncoder });
