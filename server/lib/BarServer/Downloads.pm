package BarServer::Downloads;
# A small web server: launcher settings and maps for players, and a page for adding maps.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use AnyEvent;
use AnyEvent::Handle;
use AnyEvent::Socket;
use File::Spec::Functions 'catfile';
use HTTP::Tiny;
use JSON::PP;
use BarServer::Settings 'DOWNLOAD_PORT';
use BarServer::UploadPage;

use constant {
    MAX_REQUEST_HEAD => 16_384,
    MAX_MAP_BYTES => 400_000_000,
    CHUNK_BYTES => 262_144,
    IDLE_TIMEOUT_S => 60,
};

my %REASONS = (200 => 'OK', 400 => 'Bad Request', 403 => 'Forbidden', 404 => 'Not Found', 405 => 'Method Not Allowed',
    409 => 'Conflict', 413 => 'Content Too Large', 502 => 'Bad Gateway');

# Options: maps, launcher, upload_key, upload_folder, on_upload (called with each new map).
sub new($class, %options) { return bless { %options, connections => {}, uploads => 0 }, $class }

sub start($self) {
    $self->{listener} = tcp_server undef, DOWNLOAD_PORT, sub ($socket, @) { $self->accept($socket) };
    return;
}

sub accept($self, $socket) {
    my $handle;
    my $close = sub (@) {
        my $connection = delete $self->{connections}{$handle} // return;
        unlink $connection->{upload} if $connection->{upload};
        $handle->destroy;
    };
    $handle = AnyEvent::Handle->new(
        fh => $socket, timeout => IDLE_TIMEOUT_S, rbuf_max => MAX_REQUEST_HEAD + 4 * CHUNK_BYTES, on_error => $close, on_eof => $close,
    );
    $self->{connections}{$handle} = { handle => $handle, close => $close };
    $handle->push_read(regex => qr/\r?\n\r?\n/, undef, sub ($, $head) {
        eval { $self->route($handle, parse_request($head)); 1 } or respond_text($handle, 400, "the request failed: $@");
    });
    return;
}

sub parse_request($head) {
    die "it is too long\n" if length $head > MAX_REQUEST_HEAD;
    my ($line, @headers) = split /\r?\n/, $head;
    my ($method, $path, $query) = $line =~ m{^([A-Z]+) (/[^ ?]*)(?:\?([^ ]*))? HTTP/1\.[01]$} or die "it is not HTTP\n";
    my %headers = map { /^([^:\s]+):\s*(.*?)\s*$/ ? (lc $1 => $2) : () } @headers;
    my %query = map { my ($key, $value) = split /=/, $_, 2; (decode_url($key) => decode_url($value // '')) } split /&/, $query // '';
    return { method => $method, path => decode_url($path), query => \%query, headers => \%headers };
}

sub decode_url($text) { return $text =~ tr/+/ /r =~ s/%([0-9A-Fa-f]{2})/chr hex $1/ger }

# The address that the player used, which works from their network.
sub host_of($request) {
    my ($host) = ($request->{headers}{host} // '') =~ /^([A-Za-z0-9.\-]+)(?::\d+)?$/ or die "the address is not usable\n";
    return $host;
}

sub route($self, $handle, $request) {
    my ($method, $path) = $request->@{qw(method path)};
    return $self->route_owner($handle, $request) if $method eq 'POST' || $path eq '/maps';
    return respond_text($handle, 405, 'this address only answers GET') if $method ne 'GET' && $method ne 'HEAD';
    return $self->send_launcher_settings($handle, $request) if $path eq '/launcher.json';
    return $self->send_map_search($handle, $request) if $path eq '/find';
    return $self->send_map($handle, $request, $1) if $path =~ m{^/maps/([^/\\]+)$};
    return respond($handle, 200, 'text/html; charset=utf-8', BarServer::UploadPage::html()) if $path eq '/upload';
    return respond_text($handle, 200, 'This is a server for Beyond All Reason. Ask its owner for the join link.') if $path eq '/';
    return respond_text($handle, 404, 'there is nothing here');
}

# Adding, listing and choosing maps needs the key from the upload link.
sub route_owner($self, $handle, $request) {
    my ($method, $path) = $request->@{qw(method path)};
    return respond_text($handle, 403, 'this needs the upload link that the server shows') unless ($request->{headers}{'x-upload-key'} // '') eq $self->{upload_key};
    return $self->send_map_list($handle) if $method eq 'GET' && $path eq '/maps';
    return $self->receive_map($handle, $request) if $method eq 'POST' && $path eq '/maps';
    return $self->choose_map($handle, $request->{query}{name} // '') if $method eq 'POST' && $path eq '/chosen-map';
    return respond_text($handle, 404, 'there is nothing here');
}

sub send_map_list($self, $handle) {
    my $chosen = $self->{maps}->chosen;
    return respond_json($handle, [map {
        { name => $_->{name}, chosen => $chosen && $chosen->{name} eq $_->{name} ? JSON::PP::true : JSON::PP::false }
    } $self->{maps}->list->@*]);
}

sub choose_map($self, $handle, $name) {
    eval { $self->{maps}->choose($name); 1 } or return respond_text($handle, 404, $@);
    return respond_text($handle, 200, $name);
}

sub send_launcher_settings($self, $handle, $request) {
    my $settings = eval { $self->{launcher}->settings_for(host_of($request)) } // return respond_text($handle, 502, $@);
    return respond_json($handle, $settings);
}

# BAR's downloader asks for maps by name, in the format of files-cdn.beyondallreason.dev.
sub send_map_search($self, $handle, $request) {
    my ($category, $name) = map { $_ // '' } $request->{query}->@{qw(category springname)};
    my $map = $category eq 'map' || $category eq '' ? $self->{maps}->find_by_name($name) : undef;
    return $self->forward_search($handle, $request->{query}) unless $map;
    my $link = 'http://' . host_of($request) . ':' . DOWNLOAD_PORT . '/maps/' . encode_url($map->{file});
    return respond_json($handle, [{
        filename => $map->{file}, springname => $map->{name}, md5 => $map->{md5}, category => 'map', path => 'maps',
        tags => [], size => $map->{size}, mirrors => [$link],
    }]);
}

sub encode_url($text) { return $text =~ s/([^A-Za-z0-9_.~\-])/sprintf '%%%02X', ord $1/ger }

sub forward_search($self, $handle, $query) {
    my $url = $self->{launcher}->search_url . '?' . HTTP::Tiny->new->www_form_urlencode($query);
    my $answer = HTTP::Tiny->new(timeout => 10)->get($url);
    return respond_text($handle, 404, 'nobody knows this map') unless $answer->{success};
    return respond($handle, 200, 'application/json', $answer->{content});
}

sub send_map($self, $handle, $request, $file) {
    my $map = $self->{maps}->find_by_file($file) // return respond_text($handle, 404, 'there is no such map');
    open my $source, '<:raw', $map->{path} or return respond_text($handle, 404, 'the map cannot be read');
    $handle->push_write(response_head(200, 'application/x-7z-compressed', $map->{size}));
    return $handle->push_shutdown if $request->{method} eq 'HEAD';
    # The next part is only read once the last one is on its way, so large maps do not fill the memory.
    $handle->on_drain(sub ($handle) {
        if (read $source, my $part, CHUNK_BYTES) { $handle->push_write($part) }
        else { $handle->on_drain(undef); $handle->push_shutdown }
    });
    return;
}

sub receive_map($self, $handle, $request) {
    my $bytes = $request->{headers}{'content-length'} // '';
    return respond_text($handle, 400, 'the file is empty') unless $bytes =~ /^[1-9]\d{0,11}$/;
    return respond_text($handle, 413, 'the file is too large') if $bytes > MAX_MAP_BYTES;
    my $upload = catfile($self->{upload_folder}, 'upload-' . ++$self->{uploads} . '.tmp');
    open my $target, '>:raw', $upload or return respond_text($handle, 502, "the server cannot store files: $!");
    $self->{connections}{$handle}{upload} = $upload;
    my $missing = $bytes;
    $handle->on_read(sub ($handle) {
        my $part = substr $handle->{rbuf}, 0, $missing, '';
        print {$target} $part;
        $missing -= length $part;
        return if $missing > 0;
        $handle->on_read(sub { });
        close $target or return respond_text($handle, 502, "the server cannot store files: $!");
        $self->finish_upload($handle, $upload, $request->{query}{name} // '');
    });
    return;
}

sub finish_upload($self, $handle, $upload, $file) {
    my $map = eval { $self->{maps}->add($upload, $file) } // return respond_text($handle, 409, $@);
    delete $self->{connections}{$handle}{upload};
    $self->{on_upload}->($map);
    return respond_text($handle, 200, $map->{name});
}

sub response_head($status, $type, $length) {
    return "HTTP/1.1 $status $REASONS{$status}\r\nContent-Type: $type\r\nContent-Length: $length\r\n"
        . "X-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
}

sub respond($handle, $status, $type, $body) {
    $handle->push_write(response_head($status, $type, length $body) . $body);
    $handle->push_shutdown;
    return;
}

sub respond_text($handle, $status, $text) { return respond($handle, $status, 'text/plain; charset=utf-8', $text =~ s/\s+$/\n/r) }

sub respond_json($handle, $value) { return respond($handle, 200, 'application/json', encode_json($value)) }

1;
