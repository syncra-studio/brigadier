//! The shell `removal` is certain of, read into commands: words, quotes, `{a,b}`, plain variables,
//! `;` `&&` `||` `&` `|`, `( )` and a quoted heredoc. Anything else fails the whole line.

/// A piece of a word. `Char`: its character, whether the shell reads it as syntax (a pattern, `~`),
/// and whether it was quoted. `Var`'s `bare` is `${NAME%/}`. `Either` is `{a,b}`.
pub enum Piece {
    Char(char, bool, bool),
    Var {
        name: String,
        bare: bool,
        quoted: bool,
    },
    Either(Vec<Word>),
}
pub type Word = Vec<Piece>;

pub enum Command {
    /// At least one word.
    Words(Vec<Word>),
    Group(List),
}

/// Pipelines joined by `&&` or `||`.
pub struct Chain {
    pub pipelines: Vec<Vec<Command>>,
    pub background: bool,
}
pub type List = Vec<Chain>;

pub fn parse(line: &str) -> Option<List> {
    // A control character reads one way to one shell and another to the next.
    if (line.chars()).any(|c| c.is_control() && c != '\n' && c != '\t') {
        return None;
    }
    let mut p = Parser {
        text: line.chars().collect(),
        at: 0,
        heredoc: None,
    };
    p.list(false)
}

struct Parser {
    text: Vec<char>,
    at: usize,
    /// The end word of a heredoc whose text starts at the next line.
    heredoc: Option<String>,
}

impl Parser {
    fn peek(&self) -> Option<char> {
        self.text.get(self.at).copied()
    }

    fn eat(&mut self, token: &str) -> bool {
        let found = (token.chars().enumerate())
            .all(|(i, c)| self.text.get(self.at + i).copied() == Some(c));
        if found {
            self.at += token.chars().count();
        }
        found
    }

    fn blanks(&mut self) {
        loop {
            match self.peek() {
                Some(' ' | '\t') => self.at += 1,
                Some('\\') if self.text.get(self.at + 1) == Some(&'\n') => self.at += 2,
                _ => return,
            }
        }
    }

    /// Past a line's end, and the heredoc's text that starts there.
    fn newline(&mut self) -> Option<()> {
        self.at += 1;
        let Some(end) = self.heredoc.take() else {
            return Some(());
        };
        loop {
            let rest = self.text.get(self.at..).filter(|r| !r.is_empty())?;
            let line: String = rest.iter().take_while(|c| **c != '\n').collect();
            let whole = line.chars().count();
            self.at += whole;
            if line == end {
                return Some(());
            }
            self.at += 1;
        }
    }

    /// Past blanks, empty lines and comments.
    fn gap(&mut self) -> Option<()> {
        loop {
            self.blanks();
            match self.peek() {
                Some('\n') => self.newline()?,
                Some('#') => {
                    while self.peek().is_some_and(|c| c != '\n') {
                        self.at += 1;
                    }
                }
                _ => return Some(()),
            }
        }
    }

    fn list(&mut self, nested: bool) -> Option<List> {
        let mut list = vec![];
        loop {
            self.gap()?;
            match self.peek() {
                None => return (!nested && self.heredoc.is_none()).then_some(list),
                Some(')') => {
                    self.at += 1;
                    return (nested && !list.is_empty()).then_some(list);
                }
                _ => {}
            }
            let mut pipelines = vec![self.pipeline()?];
            while self.eat("&&") || self.eat("||") {
                self.gap()?;
                pipelines.push(self.pipeline()?);
            }
            let background = self.eat("&");
            if !background
                && !self.eat(";")
                && !matches!(self.peek(), None | Some('\n' | ')' | '#'))
            {
                return None;
            }
            list.push(Chain {
                pipelines,
                background,
            });
        }
    }

    fn pipeline(&mut self) -> Option<Vec<Command>> {
        let mut stages = vec![self.command()?];
        while self.peek() == Some('|') && self.text.get(self.at + 1) != Some(&'|') {
            self.at += 1;
            self.gap()?;
            stages.push(self.command()?);
        }
        Some(stages)
    }

    /// One command, up to what joins it to the next.
    fn command(&mut self) -> Option<Command> {
        // `((` is arithmetic.
        let group = match self.peek() {
            Some('(') if self.text.get(self.at + 1) != Some(&'(') => {
                self.at += 1;
                Some(self.list(true)?)
            }
            _ => None,
        };
        let mut words = vec![];
        loop {
            self.blanks();
            match self.peek() {
                None | Some('\n' | ';' | '|' | ')' | '#') => break,
                _ if self.redirect()? => {}
                Some('&') => break,
                Some('(' | '<' | '>') => return None,
                _ => words.push(self.word(&[])?),
            }
        }
        match group {
            Some(list) => words.is_empty().then_some(Command::Group(list)),
            None => (!words.is_empty()).then_some(Command::Words(words)),
        }
    }

    /// A redirect that writes no file: to `/dev/null`, one output into the other, or a heredoc whose
    /// quoted end word keeps its text as it is.
    fn redirect(&mut self) -> Option<bool> {
        for quote in ["'", "\""] {
            if self.eat(&format!("<<{quote}")) {
                let mut end = String::new();
                while !self.eat(quote) {
                    end.push(
                        self.peek()
                            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')?,
                    );
                    self.at += 1;
                }
                let whole = matches!(
                    self.peek(),
                    None | Some(' ' | '\t' | '\n' | ';' | '|' | '&' | ')')
                );
                if end.is_empty() || !whole || self.heredoc.replace(end).is_some() {
                    return None;
                }
                return Some(true);
            }
        }
        let start = self.at;
        let to = ["2>&1", "1>&2", ">&2"].iter().any(|r| self.eat(r));
        let null = !to
            && ["&>", "2>>", "1>>", ">>", "2>", "1>", ">"]
                .iter()
                .any(|r| self.eat(r))
            && {
                self.blanks();
                self.eat("/dev/null")
            };
        // Nothing may follow on it: `/dev/null.txt` is a file.
        let whole = matches!(
            self.peek(),
            None | Some(' ' | '\t' | '\n' | ';' | '|' | '&' | ')')
        );
        if (to || null) && whole {
            return Some(true);
        }
        self.at = start;
        Some(false)
    }

    /// One word, or one part of a `{a,b}` up to a character of `stops`.
    fn word(&mut self, stops: &[char]) -> Option<Word> {
        let mut word = vec![];
        while let Some(c) = self.peek() {
            if stops.contains(&c) {
                return Some(word);
            }
            match c {
                ' ' | '\t' | '\n' | ';' | '|' | '&' | '(' | ')' | '<' | '>' => break,
                '\'' => {
                    self.at += 1;
                    loop {
                        let c = self.peek()?;
                        self.at += 1;
                        match c {
                            '\'' => break,
                            c => word.push(self.quoted(c)?),
                        }
                    }
                }
                '"' => self.double(&mut word)?,
                '\\' => {
                    let next = *self.text.get(self.at + 1)?;
                    self.at += 2;
                    if next != '\n' {
                        word.push(Piece::Char(next, false, true));
                    }
                }
                '$' => word.push(self.variable(false)?),
                '{' => {
                    // No `{a,b}` inside another.
                    if !stops.is_empty() {
                        return None;
                    }
                    let mut each = vec![];
                    while self.peek() != Some('}') {
                        self.at += 1;
                        each.push(self.word(&[',', '}'])?);
                    }
                    self.at += 1;
                    if each.len() < 2 {
                        return None;
                    }
                    word.push(Piece::Either(each));
                }
                '`' | '}' | '!' => return None,
                // zsh runs `=name` as that program's path.
                '=' if word.is_empty() => return None,
                c => {
                    self.at += 1;
                    word.push(Piece::Char(c, "*?[~^#".contains(c), false));
                }
            }
        }
        // A part of a `{a,b}` must reach its end; a word stops at a blank or an operator.
        stops.is_empty().then_some(word)
    }

    /// A quoted character. One quote over a line's end would hide where a heredoc's text starts.
    fn quoted(&self, c: char) -> Option<Piece> {
        (c != '\n' || self.heredoc.is_none()).then_some(Piece::Char(c, false, true))
    }

    fn double(&mut self, word: &mut Word) -> Option<()> {
        self.at += 1;
        loop {
            match self.peek()? {
                '"' => {
                    self.at += 1;
                    return Some(());
                }
                '`' => return None,
                '$' => word.push(self.variable(true)?),
                '\\' if matches!(self.text.get(self.at + 1), Some('$' | '`' | '"' | '\\')) => {
                    word.push(Piece::Char(self.text[self.at + 1], false, true));
                    self.at += 2;
                }
                '\\' if self.text.get(self.at + 1) == Some(&'\n') => self.at += 2,
                c => {
                    self.at += 1;
                    word.push(self.quoted(c)?);
                }
            }
        }
    }

    /// `$NAME`, `${NAME}`, `${NAME%/}` or `$?`; any other form may run a command or be empty.
    fn variable(&mut self, quoted: bool) -> Option<Piece> {
        self.at += 1;
        let braced = self.eat("{");
        let mut name = String::new();
        while let Some(c) = self
            .peek()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        {
            name.push(c);
            self.at += 1;
        }
        if name.is_empty() && !braced && self.eat("?") {
            name.push('?');
        }
        let bare = braced && self.eat("%/");
        if name.is_empty() || braced && !self.eat("}") {
            return None;
        }
        // zsh reads `$NAME[1]` and `$NAME:h` as a part of its value.
        if !braced && matches!(self.peek(), Some('[' | ':')) {
            return None;
        }
        Some(Piece::Var { name, bare, quoted })
    }
}
