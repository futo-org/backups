using System.Globalization;
using System.Runtime.CompilerServices;

namespace FutoBackups.YuccaApi;

public static class ConnectionsMath
{
    private const string Symbols = "+-*/(),";

    private enum TokenKind
    {
        Number,
        Word,
        Symbol,
    }

    private readonly record struct Token(TokenKind Kind, string Text, double Number = 0);

    public static bool TryEvaluate(string expression, int cores, out int connections)
    {
        try
        {
            var value = new Parser(Tokenize(expression), cores).Parse();
            connections = (int)Math.Clamp(Math.Floor(value), 1, int.MaxValue);
            return true;
        }
        catch (Exception error) when (error is FormatException or InsufficientExecutionStackException)
        {
            connections = 0;
            return false;
        }
    }

    private static List<Token> Tokenize(string expression)
    {
        var tokens = new List<Token>();
        var index = 0;
        while (index < expression.Length)
        {
            var character = expression[index];
            if (IsJavaScriptWhiteSpace(character))
            {
                index++;
            }
            else if (char.IsAsciiDigit(character))
            {
                var digits = Run(expression, index, char.IsAsciiDigit);
                tokens.Add(new Token(TokenKind.Number, digits, double.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture)));
                index += digits.Length;
            }
            else if (char.IsAsciiLetterLower(character))
            {
                var word = Run(expression, index, char.IsAsciiLetterLower);
                tokens.Add(new Token(TokenKind.Word, word));
                index += word.Length;
            }
            else if (Symbols.Contains(character, StringComparison.Ordinal))
            {
                tokens.Add(new Token(TokenKind.Symbol, character.ToString()));
                index++;
            }
            else
            {
                throw new FormatException();
            }
        }

        return tokens;
    }

    private static bool IsJavaScriptWhiteSpace(char character) => character == '\uFEFF' || (character != '\u0085' && char.IsWhiteSpace(character));

    private static string Run(string expression, int start, Func<char, bool> belongs)
    {
        var end = start;
        while (end < expression.Length && belongs(expression[end]))
        {
            end++;
        }

        return expression[start..end];
    }

    private sealed class Parser(List<Token> tokens, int cores)
    {
        private int position;

        public double Parse()
        {
            var value = Expression();
            if (position < tokens.Count || !double.IsFinite(value)) throw new FormatException();
            return value;
        }

        private double Expression()
        {
            RuntimeHelpers.EnsureSufficientExecutionStack();
            var value = Term();
            while (NextIs("+") || NextIs("-"))
            {
                value = Next().Text == "+" ? value + Term() : value - Term();
            }

            return value;
        }

        private double Term()
        {
            var value = Factor();
            while (NextIs("*") || NextIs("/"))
            {
                value = Next().Text == "*" ? value * Factor() : value / Factor();
            }

            return value;
        }

        private double Factor()
        {
            var token = Next();
            switch (token)
            {
                case { Kind: TokenKind.Number }:
                    return token.Number;
                case { Kind: TokenKind.Word, Text: "cores" }:
                    return cores;
                case { Kind: TokenKind.Word, Text: "min" or "max" }:
                    Expect("(");
                    var left = Expression();
                    Expect(",");
                    var right = Expression();
                    Expect(")");
                    return token.Text == "min" ? Math.Min(left, right) : Math.Max(left, right);
                case { Kind: TokenKind.Symbol, Text: "(" }:
                    var inner = Expression();
                    Expect(")");
                    return inner;
                default:
                    throw new FormatException();
            }
        }

        private Token Next() => position < tokens.Count ? tokens[position++] : throw new FormatException();

        private bool NextIs(string symbol) => position < tokens.Count && tokens[position] is { Kind: TokenKind.Symbol } token && token.Text == symbol;

        private void Expect(string symbol)
        {
            if (!NextIs(symbol)) throw new FormatException();
            position++;
        }
    }
}
