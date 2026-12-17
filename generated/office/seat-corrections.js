"use strict";
function createSeatCorrections() {
    const seatCorrectionKey = 'desks.seatCorrections.v1';
    const seatCorrectionSize = 384;
    function readSeatCorrections() {
        try {
            const saved = JSON.parse(localStorage.getItem(seatCorrectionKey) ?? "null");
            if (saved && typeof saved === 'object' && !Array.isArray(saved))
                return saved;
        }
        catch { }
        return {};
    }
    function seatCorrectionId(character, version, pose) {
        return [character, version, pose].join('/');
    }
    function clampSeatCorrection(value) {
        const limit = seatCorrectionSize - 1;
        return Math.max(-limit, Math.min(limit, value));
    }
    function seatCorrection(corrections, id) {
        const value = corrections[id];
        if (Array.isArray(value) && value.length === 2 && value.every(Number.isInteger)) {
            return [clampSeatCorrection(value[0]), clampSeatCorrection(value[1])];
        }
        return [0, 0];
    }
    function saveSeatCorrection(id, [x, y]) {
        const corrections = readSeatCorrections();
        if (x || y)
            corrections[id] = [x, y];
        else
            delete corrections[id];
        localStorage.setItem(seatCorrectionKey, JSON.stringify(corrections));
        return corrections;
    }
    return Object.freeze({ readSeatCorrections, seatCorrection, seatCorrectionId, seatCorrectionKey,
        seatCorrectionSize, saveSeatCorrection, clampSeatCorrection });
}
globalThis.desksSeatCorrections = createSeatCorrections();
