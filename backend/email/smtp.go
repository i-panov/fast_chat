package email

import (
	"errors"
	"fmt"
	netmail "net/mail"
	"strings"
	"time"

	"github.com/wneessen/go-mail"
)

// smtpTimeout bounds the whole SMTP exchange, not only the connect. The
// delivery runs synchronously inside the login handler, so a server that
// accepts the connection and then stalls would hold the request forever. A
// var so tests can shrink it.
var smtpTimeout = 15 * time.Second

const subjectVerificationCode = "Fast Chat — verification code"

type SMTPSender struct {
	host     string
	port     int
	username string
	password string
	from     string
}

func NewSMTPSender(host string, port int, username, password, from string) *SMTPSender {
	return &SMTPSender{
		host:     host,
		port:     port,
		username: username,
		password: password,
		from:     from,
	}
}

func (s *SMTPSender) SendCode(recipient, code string) error {
	if err := checkHeaderValue(recipient); err != nil {
		return err
	}

	if err := checkHeaderValue(s.from); err != nil {
		return err
	}

	if _, err := netmail.ParseAddress(s.from); err != nil {
		return fmt.Errorf("smtp sender address: %w", err)
	}

	if _, err := netmail.ParseAddress(recipient); err != nil {
		return fmt.Errorf("smtp recipient address: %w", err)
	}

	body := fmt.Sprintf("Your verification code: %s\r\n\r\nIt expires in 10 minutes.", code)

	message := mail.NewMsg()
	if err := message.From(s.from); err != nil {
		return fmt.Errorf("smtp from header: %w", err)
	}
	if err := message.To(recipient); err != nil {
		return fmt.Errorf("smtp to header: %w", err)
	}
	message.Subject(subjectVerificationCode)
	message.SetBodyString(mail.TypeTextPlain, body)

	client, err := s.client()
	if err != nil {
		return err
	}

	return client.DialAndSend(message)
}

// client builds the go-mail client for this sender. The TLS policy is
// opportunistic: STARTTLS is used whenever the server advertises it, and a
// plaintext relay still works (the deployment is expected to point at a relay
// that does advertise TLS, since credentials travel in the dialogue). Port 465
// is implicit TLS from the first byte.
func (s *SMTPSender) client() (*mail.Client, error) {
	options := []mail.Option{
		mail.WithPort(s.port),
		mail.WithTimeout(smtpTimeout),
	}

	if s.port == 465 {
		options = append(options, mail.WithSSL())
	} else {
		options = append(options, mail.WithTLSPolicy(mail.TLSOpportunistic))
	}

	if s.username != "" {
		options = append(options,
			mail.WithSMTPAuth(mail.SMTPAuthPlain),
			mail.WithUsername(s.username),
			mail.WithPassword(s.password),
		)
	}

	client, err := mail.NewClient(s.host, options...)
	if err != nil {
		return nil, fmt.Errorf("smtp client: %w", err)
	}

	return client, nil
}

// checkHeaderValue rejects CR/LF in an address used as a mail header: a
// direct caller (bypassing isValidEmail-style validation) could otherwise
// inject extra headers through the recipient or the configured sender.
var (
	errEmailAddressEmpty          = errors.New("email address is empty")
	errEmailAddressForbiddenChars = errors.New("email address contains forbidden characters")
)

func checkHeaderValue(addr string) error {
	if addr == "" {
		return errEmailAddressEmpty
	}

	if strings.ContainsAny(addr, "\r\n") {
		return errEmailAddressForbiddenChars
	}

	return nil
}
