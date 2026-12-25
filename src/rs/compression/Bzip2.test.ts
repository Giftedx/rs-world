import { Bzip2 } from "./Bzip2";

// The compressed samples come from libbz2 with blocks of 100 kB, without the header "BZh1".
const unpack = (base64: string, size: number, change?: (data: Uint8Array) => Uint8Array) => {
    const data = Uint8Array.from(Buffer.from(base64, "base64"));
    return new Uint8Array(Bzip2.decompress(change ? change(data) : data, size).buffer);
};

// A few random bytes between common ones: the rare ones have codes of more than 10 bits.
let seed = 1;
const mixed = Uint8Array.from({ length: 3000 }, (_, i) => {
    seed = (seed * 48271) % 2147483647;
    return seed % 8 ? i % 3 : (seed >> 8) & 255;
});
const MIXED = `
    MUFZJlNZzQl9ZwAADn//+fc51/d/ci/3m3/2z6/vf6e63vOf/tU9f6p66u5/v/1QA/4AAAGAQAGhkaMg0000NGjTQDEy
    GmmRoaBiGJkGmgAAANGhiaaDRowQNMhkA0YmI00wap/pJKgGgAAAAABoAAAAABoAANADQAAAAAAAANAAGRAAaGRoyDTT
    TQ0aNNAMTIaaZGhoGIYmQaaAAAA0aGJpoNGjBA0yGQDRiYjTTEABoZGjINNNNDRo00AxMhppkaGgYhiZBpoAAADRoYmm
    g0aMEDTIZANGJiNNMEKpUpsk2iMJgIbIaT0GhkCG0jyNNGk9EGAmT00DRoAR5JtIeAjJk0yBlNkT0nqempmo20amNJ5S
    MKP9R4M766jzcADdShq9Xg9PKHwzyJddO9z2CvmSu/nwePghyIdFyuyyRtbfbbAM3PJw5uDt4/7P9JB7GNhAn/JDVwZO
    MtAejPFzGCedKP5IA1+fwVM5AB5U5TtsP1Qj18O6k6yB0960p3sBpp6KdBIaeTs+hwANTZ/V4H9o+eQTaQplJ9KXfT5F
    w7xZ3kIfXL3MhrJQ2sD9MKamE2cZqwk0nx4AYkg48LqoTMw/PB08n64DgwclCu2svG4hTM67AeFDuofTvvvayvHhA+9C
    d/AHAnFjdymJKZ2AMaA0NoZ7Cex6bANPHXSmwvWtzAHEgeolzEnQQm7gNfAOdg0HFwQOdl0EGyj4oT1LxIDKQ5q2EYkA
    f/n6IfFgeSh4srvoE/jDzsIcSciH3Ob4GSVNHH2QnOQD7ELl4D2oE0s7HgYJ7cGZqUTcymqgDMxs5xJR9eDTSBt5e6jb
    cfB4e3w96D81t4PDlfbk72A0kj9kfRDi81gB4F8kHUyH2webHDjfwmcg2s+lcpDtNxPG7nAQych6vy4KPievhppdLD/6
    ceDs7QyLpoXWy7iDF+rA3EBxIQz0HsQ/3nURqLeTubhSYkdHBlp1Eh9U48hz+Pg/ggTz5HIsSAyUZPP4J80d3Bx5XewC
    b2A8aTbbXB1snf8HA0VjcjBA7yXuoHqr34NjDi2/n/MJooDIhThS+9fos7DjSPV2ql4MPLSYsCfXCPDjUxjQjyIfChz8
    DxpTiSayR9CDZcbDNxjy5yT0ZDix6ELo5Mi3cnKyGegH4oPPh6u4Ep0nR4J+WRMiA7SXk7GyplasZywg5MTATbDXtwAJ
    jG5m8U2hQ0ciHCG2Du8LQw0aVzw6D+ymlSTwobbmbQr6QU4rZCTn2zTgY6WMNKBSAkm2ImF7RQKExgxzMeQHMhEMmEnM
    hCDmQ5ggR1C3Scmn8IuMTURPJtjWDiEQJPxkQMGLOChEeAUcumc8wTSE2LjZSil0vVUM9UpyBttUkRGLaghOlcQIdNCf
    8rs8pImBNiPNTugJTr/i7kinChIZoS+s4A==
`;

// A run of 5000 equal bytes, and more data than one block takes.
const long = Uint8Array.from({ length: 130000 }, (_, i) => (i < 5000 ? 0 : i % 10));
const LONG = `
    MUFZJlNZQFDl+wAACcAg/+AAQAAIIACQIGgaAUqmgMTdGMCaIFRwKFRvkgVHZAqPCBUekCo+IFRkgVGiBUbIFRkn5igr
    JMprKE7kHoABOegAD/wEAA0E1UCDBSqGCb8KFYChWMhQrVUhWwlRkJUaCVGwlRwJUfhKjou5IpwoSGFrdYEA
`;

test("unpacks what libbz2 packed", () => {
    expect(Buffer.compare(unpack(MIXED, mixed.length), mixed)).toBe(0);
    expect(Buffer.compare(unpack(LONG, long.length), long)).toBe(0);
});

test("throws for data that is damaged, is cut short or has another size", () => {
    const flip = (data: Uint8Array) => data.map((byte, i) => (i === 500 ? byte ^ 1 : byte));
    const cut = (data: Uint8Array) => data.subarray(0, 500);
    expect(() => unpack(MIXED, mixed.length, flip)).toThrow("Invalid bzip2 data");
    expect(() => unpack(MIXED, mixed.length, cut)).toThrow("Invalid bzip2 data");
    expect(() => unpack(MIXED, 2999)).toThrow("3000 bytes and not 2999");
});
