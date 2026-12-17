namespace Desks;

internal sealed partial class Store
{
    // Startup touches local state only. External publications must never be replayed here.
    public int Recover() => Tx(() =>
    {
        RecoverCliUsage();
        RecoverSupplements();
        RecoverDesignSteps();
        RecoverBuildRuns();
        return RecoverInterruptedRuns();
    });
}
