namespace Harness;

public static class Stats
{
    public static double Median(List<double> values) => Percentile(values, 50);

    /// <summary>Nearest-rank percentile, rounded to 0.01 ms.</summary>
    public static double Percentile(List<double> values, double p)
    {
        if (values.Count == 0) return double.NaN;
        var sorted = values.Order().ToList();
        var rank = (int)Math.Ceiling(p / 100 * sorted.Count) - 1;
        return Math.Round(sorted[Math.Clamp(rank, 0, sorted.Count - 1)], 2);
    }
}
