namespace MjmlTailwind.Tests;

public sealed class ExamplesClient : IAsyncLifetime
{
    public MjmlTailwindClient Client { get; } = new(Repo.Options(o =>
    {
        o.ConfigPath = "examples/mjml-tailwind.config.json";
        o.CacheEnabled = false;
    }));

    public ValueTask InitializeAsync() => new(Client.StartAsync());
    public ValueTask DisposeAsync() => Client.DisposeAsync();
}

public sealed class OutputTests(ExamplesClient examples) : IClassFixture<ExamplesClient>
{
    public static TheoryData<string, bool> Examples => new()
    {
        { "button", false }, { "card", false }, { "list", false },
        { "button", true }, { "card", true }, { "list", true },
    };

    [Theory]
    [MemberData(nameof(Examples))]
    public async Task Matches_the_one_off_CLI_byte_for_byte(string example, bool html)
    {
        var file = $"examples/{example}.mjml";
        string[] arguments = html ? [file, "-c", "examples/mjml-tailwind.config.json", "--html"] : [file, "-c", "examples/mjml-tailwind.config.json"];
        var expected = Repo.RunCli(arguments);
        Assert.True(expected.Code == 0, expected.Stderr);

        var source = await File.ReadAllTextAsync(Path.Combine(Repo.Root, file));
        var result = await examples.Client.TransformAsync(source, new TransformOptions { Filename = file, Html = html });

        Assert.True(result.Ok);
        Assert.Null(result.Error);
        Assert.Equal(expected.Stdout, html ? result.Html : result.Mjml);
        Assert.Null(html ? result.Mjml : result.Html);
        // The diagnostics are the ones the CLI prints, formatted the same way.
        Assert.Equal(expected.Stderr.TrimEnd(), string.Join('\n', result.Diagnostics));
        Assert.Equal(examples.Client.CliVersion, Repo.RunCli(["--version"]).Stdout.Trim());
    }

    [Fact]
    public async Task Returns_typed_diagnostics_and_follows_strict()
    {
        const string warn = """<mjml><mj-body><mj-section background-color="#000000" class="bg-white"><mj-column/></mj-section></mj-body></mjml>""";
        const string error = "<mjml>\n<mj-body>\n<mj-text class=\"text-nope\">x</mj-text>\n</mj-body>\n</mjml>";

        await using var lenient = new MjmlTailwindClient(Repo.Options(o => o.CacheEnabled = false));
        var warned = await lenient.TransformAsync(warn, new TransformOptions { Filename = "warn.mjml" });
        Assert.True(warned.Ok);
        var warning = Assert.Single(warned.Diagnostics);
        Assert.Equal(DiagnosticSeverity.Warning, warning.Severity);
        Assert.Equal("class-overrides-attribute", warning.Code);
        Assert.Equal("mj-section", warning.Tag);
        Assert.Equal("warn.mjml", warning.Filename);
        Assert.Null(warning.ClassName); // this code names no single class
        Assert.Equal(Repo.RunCli([], warn).Stderr.TrimEnd(), warning.ToString().Replace("warn.mjml", "<stdin>", StringComparison.Ordinal));

        // An error isn't rendered, even when HTML was asked for: its MJML comes back as it is.
        var failed = await lenient.TransformAsync(error, new TransformOptions { Filename = "bad.mjml", Html = true });
        Assert.False(failed.Ok);
        Assert.Null(failed.Error);
        Assert.Null(failed.Html);
        Assert.NotNull(failed.Mjml);
        var unknown = Assert.Single(failed.Diagnostics);
        Assert.Equal((DiagnosticSeverity.Error, "unknown-class", "text-nope", 3), (unknown.Severity, unknown.Code, unknown.ClassName, unknown.Line));
        var thrown = Assert.Throws<MjmlTailwindTransformException>(() => failed.EnsureOk());
        Assert.Contains("bad.mjml:3:", thrown.Message, StringComparison.Ordinal);
        // The same line the CLI prints for it.
        var cli = Repo.RunCli([], error);
        Assert.Equal(1, cli.Code);
        Assert.Equal(cli.Stderr.TrimEnd(), unknown.ToString().Replace("bad.mjml", "<stdin>", StringComparison.Ordinal));

        await using var strict = new MjmlTailwindClient(Repo.Options(o => o.Strict = true));
        var strictResult = await strict.TransformAsync(warn, new TransformOptions { Filename = "warn.mjml" });
        Assert.False(strictResult.Ok);
        Assert.Equal(warned.Mjml, strictResult.Mjml);
    }

    [Fact]
    public async Task Passes_auto_dark_through()
    {
        var source = Repo.Section("bg-brand");
        await using var on = new MjmlTailwindClient(Repo.Options(o => o.ConfigPath = Repo.Config));
        await using var off = new MjmlTailwindClient(Repo.Options(o => { o.ConfigPath = Repo.Config; o.AutoDark = false; }));
        Assert.Contains("background-color--dark=", (await on.TransformAsync(source)).Mjml, StringComparison.Ordinal);
        Assert.DoesNotContain("--dark", (await off.TransformAsync(source)).Mjml, StringComparison.Ordinal);
    }
}
