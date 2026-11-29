// Test module whose recall always throws: Memi must keep working.
export default { recall() { throw new Error('faulty recall'); } };
