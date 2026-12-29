use component::Error;

use crate::js;

pub const DEFAULT_MAX_DEPTH: usize = 3000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectionsProfile {
    Sdk,
    DotNet,
    MacOs,
}

pub fn connections(expression: &str, cores: u32, profile: ConnectionsProfile) -> Option<f64> {
    match profile {
        ConnectionsProfile::Sdk => {
            evaluate_connections_math(expression, f64::from(cores)).ok().map(|value| js::max(1.0, value.floor()))
        }
        ConnectionsProfile::DotNet => evaluate_connections_math(expression, f64::from(cores))
            .ok()
            .map(|value| value.floor().clamp(1.0, f64::from(i32::MAX))),
        ConnectionsProfile::MacOs => Some(integer_only(expression).unwrap_or(i64::from(cores)).max(1) as f64),
    }
}

fn integer_only(expression: &str) -> Option<i64> {
    expression.trim_matches(is_foundation_whitespace).parse().ok()
}

fn is_foundation_whitespace(character: char) -> bool {
    matches!(
        character,
        '\t' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200b}' | '\u{202f}' | '\u{205f}' | '\u{3000}'
    )
}

pub fn is_valid_connections_math(expression: &str) -> bool {
    evaluate_connections_math(expression, 1.0).is_ok()
}

pub fn evaluate_connections_math(expression: &str, cores: f64) -> Result<f64, Error> {
    evaluate_connections_math_within(expression, cores, DEFAULT_MAX_DEPTH)
}

pub fn evaluate_connections_math_within(expression: &str, cores: f64, max_depth: usize) -> Result<f64, Error> {
    let tokens = tokenize(expression)?;
    let value = Evaluator { tokens: &tokens, position: 0, cores, max_depth }.evaluate()?;
    if value.is_finite() {
        Ok(value)
    } else {
        Err(Error::new("TypeError", "connections_math expression did not evaluate to a finite number"))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Token<'a> {
    Number { text: &'a str, value: f64 },
    Word(&'a str),
    Symbol(char),
}

impl Token<'_> {
    fn unexpected(self) -> Error {
        let shown = match self {
            Self::Number { text, .. } | Self::Word(text) => text.to_owned(),
            Self::Symbol(symbol) => symbol.to_string(),
        };
        invalid(format!("Unexpected token '{shown}' in connections_math expression"))
    }
}

fn invalid(message: impl Into<String>) -> Error {
    Error::plain(message)
}

fn tokenize(expression: &str) -> Result<Vec<Token<'_>>, Error> {
    let mut tokens = Vec::new();
    let mut rest = expression;
    while let Some(character) = rest.chars().next() {
        let length = match character {
            _ if js::is_space(character) => character.len_utf8(),
            '0'..='9' => {
                let text = leading(rest, |byte| byte.is_ascii_digit());
                tokens.push(Token::Number { text, value: text.parse().unwrap_or(f64::NAN) });
                text.len()
            }
            'a'..='z' => {
                let text = leading(rest, |byte| byte.is_ascii_lowercase());
                tokens.push(Token::Word(text));
                text.len()
            }
            '+' | '-' | '*' | '/' | '(' | ')' | ',' => {
                tokens.push(Token::Symbol(character));
                1
            }
            _ => {
                let shown = if character.len_utf16() == 1 { character } else { char::REPLACEMENT_CHARACTER };
                return Err(invalid(format!("Unexpected character '{shown}' in connections_math expression")));
            }
        };
        rest = &rest[length..];
    }
    Ok(tokens)
}

fn leading(text: &str, belongs: impl Fn(u8) -> bool) -> &str {
    &text[..text.bytes().position(|byte| !belongs(byte)).unwrap_or(text.len())]
}

#[derive(Clone, Copy)]
enum Choice {
    Min,
    Max,
}

#[derive(Clone, Copy)]
enum Enclosure {
    Root,
    Parentheses,
    FirstArgument(Choice),
    SecondArgument(Choice, f64),
}

struct Level {
    enclosure: Enclosure,
    sum: Option<(f64, char)>,
    product: Option<(f64, char)>,
}

impl Level {
    fn new(enclosure: Enclosure) -> Self {
        Self { enclosure, sum: None, product: None }
    }

    fn multiply(&mut self, factor: f64) -> f64 {
        match self.product.take() {
            Some((left, '*')) => left * factor,
            Some((left, _)) => left / factor,
            None => factor,
        }
    }

    fn add(&mut self, term: f64) -> f64 {
        match self.sum.take() {
            Some((left, '+')) => left + term,
            Some((left, _)) => left - term,
            None => term,
        }
    }
}

struct Evaluator<'a> {
    tokens: &'a [Token<'a>],
    position: usize,
    cores: f64,
    max_depth: usize,
}

impl Evaluator<'_> {
    fn evaluate(&mut self) -> Result<f64, Error> {
        let mut levels = vec![Level::new(Enclosure::Root)];
        loop {
            let mut value = match self.operand()? {
                Operand::Value(value) => value,
                Operand::Enclosed(enclosure) => {
                    if levels.len() > self.max_depth {
                        return Err(Error::new("RangeError", "Maximum call stack size exceeded"));
                    }
                    levels.push(Level::new(enclosure));
                    continue;
                }
            };
            while let Some(level) = levels.last_mut() {
                value = level.multiply(value);
                if let Some(operator) = self.accept(['*', '/']) {
                    level.product = Some((value, operator));
                    break;
                }
                value = level.add(value);
                if let Some(operator) = self.accept(['+', '-']) {
                    level.sum = Some((value, operator));
                    break;
                }
                match level.enclosure {
                    Enclosure::Root => return self.finish(value),
                    Enclosure::Parentheses => self.expect(')')?,
                    Enclosure::FirstArgument(choice) => {
                        self.expect(',')?;
                        level.enclosure = Enclosure::SecondArgument(choice, value);
                        break;
                    }
                    Enclosure::SecondArgument(choice, left) => {
                        self.expect(')')?;
                        value = match choice {
                            Choice::Min => js::min(left, value),
                            Choice::Max => js::max(left, value),
                        };
                    }
                }
                levels.pop();
            }
        }
    }

    fn operand(&mut self) -> Result<Operand, Error> {
        match self.next()? {
            Token::Number { value, .. } => Ok(Operand::Value(value)),
            Token::Word("cores") => Ok(Operand::Value(self.cores)),
            Token::Word("min") => self.arguments(Choice::Min),
            Token::Word("max") => self.arguments(Choice::Max),
            Token::Word(word) => Err(invalid(format!("Unknown identifier '{word}' in connections_math expression"))),
            Token::Symbol('(') => Ok(Operand::Enclosed(Enclosure::Parentheses)),
            token @ Token::Symbol(_) => Err(token.unexpected()),
        }
    }

    fn arguments(&mut self, choice: Choice) -> Result<Operand, Error> {
        self.expect('(')?;
        Ok(Operand::Enclosed(Enclosure::FirstArgument(choice)))
    }

    fn finish(&self, value: f64) -> Result<f64, Error> {
        if self.position < self.tokens.len() {
            return Err(invalid("Unexpected trailing tokens in connections_math expression"));
        }
        Ok(value)
    }

    fn next(&mut self) -> Result<Token<'_>, Error> {
        let token = self.tokens.get(self.position).copied();
        self.position += 1;
        token.ok_or_else(|| invalid("Unexpected end of connections_math expression"))
    }

    fn accept(&mut self, symbols: [char; 2]) -> Option<char> {
        match self.tokens.get(self.position) {
            Some(Token::Symbol(symbol)) if symbols.contains(symbol) => {
                self.position += 1;
                Some(*symbol)
            }
            _ => None,
        }
    }

    fn expect(&mut self, symbol: char) -> Result<(), Error> {
        if self.next()? == Token::Symbol(symbol) {
            Ok(())
        } else {
            Err(invalid(format!("Expected '{symbol}' in connections_math expression")))
        }
    }
}

enum Operand {
    Value(f64),
    Enclosed(Enclosure),
}
